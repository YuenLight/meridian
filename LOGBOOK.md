# Log book

What changed between the file the group started from and this build: what the
original was, what was added, what was broken and how it was fixed, and how each
claim was checked. The first half is a comparison of two artifacts; the second
half is the work done on top of the first.

Written for the group, not for a changelog tool: the goal is that somebody
reading only this file can explain the project's history out loud.

## 廣東話速讀 / Read this first

呢份 log book 係寫俾組員睇嘅：睇完下面幾點，就講得出個 project 做過咩。
詳細嘅技術記錄喺第 1–10 節（英文），每一項講法後面都寫咗點樣驗證。

- **原版（Ken 版）**：得一個 HTML 檔，登入、角色、資料全部係假嘅。密碼寫死喺
  網頁、網址加 `?role=admin` 就變管理員、資料只存喺自己部機、兩個人同時改會互相蓋掉。
- **而家呢個版本**：介面幾乎一樣，但登入、權限、資料全部由伺服器同 SQLite 話事。
  密碼用 scrypt 雜湊，session 係睇唔到嘅 `HttpOnly` cookie，角色每次請求都重新查資料庫。
- **今次新加**：姓名分 Given／Middle／Surname、電話欄、目的地分六格（儲存時照樣
  合併成一行，舊資料同舊 API 照用）；倉務 Inbound 有條碼同 **Scan to receive**
  （掃碼槍、手打、或者開鏡頭都得）；管理員可以改、刪、改 tracking ID 貨件。
- **點證明真係得**：Playwright 7/7 通過；管理員改貨件用 43 項 API 矩陣測；
  兩部機同一秒各寫 8 條，16/16 成功冇漏；重建出嚟嘅單一檔案同原本逐位元相同。
- **想睇短版**：`變更報告-廣東話短版.md`（唔使識寫程式都睇得明）。

---

## 1. The two artifacts / 兩個版本

| | Original ("ken version") | This build |
| --- | --- | --- |
| File | `meridian(ken version).html` | `site/` (3 pages) → `public/meridian.html` |
| Size | 346,412 bytes, 97 lines, one file | 345,812 bytes built; 3 source pages |
| Sign-in page | 102,342 chars, embedded as base64 | 103,512 chars in `site/index.html` |
| Console page | 97,291 chars, embedded as base64 | 95,667 chars in `site/console.html` |
| Network page | 57,547 chars, embedded as base64 | 57,547 chars, unchanged |
| How it runs | open the file; everything happens in the browser | `node server/server.mjs`; SQLite behind an API |
| Storage | `localStorage`, key `mf-state-v1` | SQLite at `data/meridian.db` |
| Session | `localStorage`, key `mf-session` | an `HttpOnly` cookie, `mf-session` |
| Accounts | a table of three constant accounts in the page source | rows in a `users` table, scrypt hashes |
| Server code | none — `fetch("/api/…")` appears 0 times | `server/server.mjs`, `db.mjs`, `auth.mjs` |

Both files share the same shell: one `index.html` with an `<iframe id="view">`,
the three pages base64-encoded into a `DOCS` object and mounted through
`srcdoc`. That part was kept, because it is what makes the project one file.

**The original was honest about what it was.** Its console opens with:

> None of this is authentication or a database. The requirements document asks
> for server-side verification and hashed passwords; this is the interface those
> calls would feed.

This build is that sentence's second half: the interface is the same, and the
calls now exist.

## 2. What the original actually did / 原版實際做咗啲咩

Read out of the file, not paraphrased:

```js
// site/index.html, original
var ACCOUNTS = {
  customer: {
    idLabel: "Tracking email",
    account: "nadia@example.com",
    password: "parcel2026",          // <- in the page source
    holder: "Nadia Rahman"
  },
  warehouse: { account: "ops.dock@meridian.example", password: "dock4471", … },
  admin:     { account: "admin@meridian.example",    password: "admin2026", … }
};

async function checkCredentials(credentials) {
  var expected = ACCOUNTS[activeRole];
  …
  await wait(reducedMotion.matches ? 250 : 1100);   // the scan-bar delay
  var matches =
    credentials.account.toLowerCase() === expected.account.toLowerCase() &&
    credentials.password === expected.password;

  if (matches) {
    window.localStorage.setItem("mf-session", JSON.stringify({
      role: activeRole, name: expected.holder, email: expected.account,
      at: new Date().toISOString(), logged: false
    }));
    …
  }
}
```

```js
// site/console.html, original
var STORE_KEY = "mf-state-v1";
var SESSION_KEY = "mf-session";

var session = readSession();
if (!session) { window.__mfGo("signin"); return; }
var state = readStore();
```

```js
// site/console.html, original: an account change, applied to one browser
function toggleUser(id) {
  for (var i = 0; i < state.users.length; i++) {
    …
    u.active = !u.active;
    log(u.active ? "Restored account" : "Suspended account", u.email);
    writeStore();                              // localStorage, this browser only
```

Marker counts, original file (shell + the three decoded pages):

| Marker | Count |
| --- | --- |
| `ACCOUNTS` | 3 |
| `checkCredentials` | 2 |
| `parcel2026` / `dock4471` / `admin2026` | 2 / 2 / 2 |
| `mf-state-v1` / `mf-session` | 1 / 2 |
| `readStore` / `writeStore` | 2 / 12 |
| `readSession` / `writeSession` | 2 / 2 |
| `localStorage.getItem` / `localStorage.setItem` | 8 / 6 |
| `function seed()` (client-side demo data) | 1 |
| `URLSearchParams(window.__mfSearch).get("role")` | 1 |
| `VIEWS[wanted]` (the role switch that admitted it) | 1 |
| `fetch("/api` / `/api/session` / `/api/state` | 0 / 0 / 0 |

Everything the system knew was in one browser, in one JSON document, and the
role that document claimed was chosen by whoever wrote it.

## 3. The four things that were replaced / 換走咗嘅四樣嘢

**The store.** `readStore()` / `writeStore()` wrote the whole document under
`mf-state-v1`. Every mutation now calls a route and adopts the state that comes
back, so the client never merges and two people editing at once cannot overwrite
each other. `writeStore` went from 12 call sites to 0.

**The session.** It was a JSON blob any user could forge with devtools; a role
was something the page asserted. It is now an opaque token in an `HttpOnly`
cookie the page cannot read, and the API re-reads the caller's role from the
`users` table on **every request** — so demoting or suspending an account takes
effect on the next click rather than whenever a session happens to expire.

**The sign-in check.** `checkCredentials()` compared the submitted password to a
constant in the page source and then wrote its own session. It now posts to
`/api/session` and lets the server decide. The demo passwords left the pages
(`parcel2026`, `dock4471`, `admin2026`: 0 occurrences); they exist only as seed
input and as scrypt hashes in the database.

**The `?role=admin` back door.** The old console read a role out of the URL:

```js
var wanted = new URLSearchParams(window.__mfSearch).get("role");
if (wanted && VIEWS[wanted]) return { role: wanted, ... };
```

`#/console?role=admin` opened the administrator console with no password at all.
As a demo of a UI that was harmless; with a database behind it, it was an open
door. The console now asks `/api/session` who is signed in. `role` in the query
string does nothing.

---

## 4. New functions / 新增功能

### 4.1 The API the pages now talk to

| Method | Route | Who |
| --- | --- | --- |
| `POST` | `/api/session` | anyone (sign in) |
| `DELETE` | `/api/session` | anyone (sign out) |
| `GET` | `/api/session`, `/api/state` | any signed-in user |
| `POST` | `/api/packages` | warehouse, admin |
| `POST` | `/api/packages/:id/load` · `/depart` | warehouse, admin |
| `POST` | `/api/packages/load-all` · `/depart-all` | warehouse, admin |
| `POST` | `/api/users` | admin |
| `POST` | `/api/users/:id/toggle` · `/role` · `/password` | admin |
| `DELETE` | `/api/users/:id` | admin |
| `POST` | `/api/permissions` | admin |
| `POST` | `/api/reads` | any signed-in user |
| `GET` | `/api/health` | anyone (is it up, and how many accounts) |

Roles are declared per route and default to deny: a route that does not name its
roles rejects everyone. Validation is re-done on the server, so a hand-rolled
request cannot skip the form's rules.

### 4.2 Account administration

The Users screen had Create account, Suspend/Restore and a role selector. Two
powers were missing, and the README listed the first of them as a known gap
("there is no way to change it afterwards"):

**Reset password.** `POST /api/users/:id/password`. With no body the server
issues a one-time password and returns it once, which is the contract creating
an account already uses; with `{"password": "…"}` it sets the given one (at least
8 characters). Either way every session for that account is dropped, because a
password is a credential and a stolen cookie must not outlive the reset — except
the administrator's own session when they are resetting their own password,
since signing the caller out with their own click would make the button
unusable. Audited as `Issued a new password` or `Changed password`.

**Delete account.** `DELETE /api/users/:id`. An account cannot be deleted with
the session that is deleting it, and the last active administrator cannot be
deleted. Sessions and notification reads cascade; parcels do not, because
freight records are keyed by the customer's email address rather than by the
account. The count is written into the audit line — `Deleted account |
someone@example.com (3 parcels kept)` — because that is the part that would
otherwise surprise someone.

On the screen each row now carries Suspend/Restore, **Reset password** and
**Delete**. Delete asks twice: the first click arms the button and says so in the
status line, the second removes the account, and **any other click in the work
area disarms it**. A native `confirm()` was rejected: this console opens no
dialogs anywhere, and one would have been the only modal in the product.

### 4.3 Running it: one command, and a real stop

| | Command |
| --- | --- |
| start, stay in the window | `.\start.ps1` |
| start detached, survive the terminal | `.\start.ps1 -Background` — or double-click `start.bat` |
| stop | `.\start.ps1 -Stop` — or double-click `stop.bat` |
| another port / address | `-Port 8080`, `-Bind 0.0.0.0` |
| share on a network | `.\start.ps1 -Bind 0.0.0.0 -Background`, then `http://<your-ip>:3000/` |

`start.ps1` checks that node exists and is new enough for `node:sqlite`, refuses
to start a second copy on a busy port, waits for the socket to accept **before**
opening the browser (which is what `ERR_CONNECTION_REFUSED` on a fast machine
was), records `<pid> <port>` in `logs\server.pid`, and with `-Background`
detaches the server so closing the window does not kill it. `-Stop` only kills
what it can identify as node.

### 4.4 The build step works again

`build-single.mjs` was referenced by the README and **did not exist**, so
`public/meridian.html` could not be rebuilt from `site/`: any edit to the source
pages would silently fail to reach the file the server actually serves. It is
restored, and it reproduces the original build byte for byte (see §6).

Same for the console's edit pipeline: `tools/patch-console.mjs` applies every
console change as an asserted replacement that must match exactly once, and the
new account UI went in the same way, replayed from `site/console.html.orig`.

### 4.5 Documentation

`README.md` gained: how to share the app, how to start and stop it, the two new
routes, three more security properties, and a rewritten known-gaps section. This
file is the history behind all of it.

### 4.6 The double-click layer

The server is one command, but one command still assumes a terminal — and the
people this build gets handed to do not use one. The launchers that grew around
it exist so that nothing in a demonstration needs typing:

| Double-click | What it does | What it leaves alone |
| --- | --- | --- |
| `start.bat` | starts the server; if the machine has no Node — or one older than 22.5 — fetches a portable copy into `runtime\` first | — |
| `share.bat` | the same server bound to `0.0.0.0`, so the other machines can open `http://<this-pc>:3000/` | — |
| `stop.bat` | stops the server | the tunnel |
| `status.ps1` / `status.bat` | what is up, every link worth sending right now, the one thing to double-click next | — |
| `tunnel.ps1` / `tunnel.bat` | a Cloudflare quick tunnel to `127.0.0.1:3000`; fetches `cloudflared.exe` on first use, checking the release digest first, and prints the public link | — |
| `tunnelStop.bat` | stops the tunnel | the server, and every local link |

Three details are deliberate rather than incidental:

- **`tunnel.bat` refuses to run without a server.** A tunnel pointing at a port
  with no listener produces a link that looks fine and answers Cloudflare's 502;
  the other person discovers it, not you. The script probes
  `http://127.0.0.1:3000/` first and stops with *Nothing is answering … Start the
  server first*.
- **One tunnel at a time.** Starting a new one stops any old one first: a
  leftover process keeps serving a link that no longer works, which is the most
  confusing possible outcome.
- **`tunnelStop.bat` is a separate file because a double-click cannot pass an
  argument.** `tunnel.bat stop` is the same command typed; the file is what makes
  the common case one click. `stop.bat` and `tunnelStop.bat` stay separate for
  the same reason: stopping the server and closing the internet door are
  different intentions, and closing the door must not take the whole app down.

The link is new on every start — a quick tunnel takes no account, so Cloudflare
picks a random hostname and the previous one dies permanently. Anyone who was
sent the old link needs the new one. What does not change is the origin: restart
the server alone and the tunnel reconnects to it on the same URL.

**How this was checked.** The launchers were run, not just read. `start.bat` on a
machine whose `node.exe` was a fake v18.16.0: it fetched the portable runtime and
started anyway. `tunnel.bat` end to end: the release digest matched, `cloudflared
version 2026.10.1` ran, and the printed URL answered 200 from a public address.
`status.bat` with the server and the tunnel both up. The post-stop check inside
`tunnelStop.bat` was exercised in both directions — with `cloudflared` running it
reports *STILL running*, with no such process it reports *gone*. The command that
wrapper calls, `tunnel.ps1 -Stop`, had already stopped two live tunnels during
this work (`Stopping cloudflared (PID 26952)`, `(PID 7272)`, `Tunnel stopped.`);
the wrapper itself was deliberately left unexecuted against the live tunnel so
that a working public link was not replaced for no reason.

---

### 4.7 Real barcodes on the tracking card

The tracking card had carried a `.barcode` div since the original: a 54x26 box
painted with a `repeating-linear-gradient`. Every parcel got the same stripes,
they were derived from nothing, and `aria-hidden` kept them away from assistive
technology. It looked like a waybill without being one - the interface asserting
a capability it did not have.

It is now the tracking ID encoded as **Code 128 subset B**, the symbology a
shipping label actually carries: a 107-entry pattern table and a mod-103 check
symbol, hand-written into the page by `tools/patch-barcode.mjs`, with no
dependency to declare. Bars are inline SVG at exact module widths, ten modules of
quiet zone each side, and the ID in human-readable form beneath. Near-black bars
on a white plate in both themes, because a scanner needs dark bars against a
light quiet zone and theme colours would paint pale bars on the dark surface.

**How this was checked.** Not by looking at it. The rasterised SVG was read back
by an independent decoder (zxing, in a scratch directory - nothing added to the
project): it returned `MF248117288` and `MF248117311` for those two parcels,
including from a render scaled to 2.273 px per module. The module widths measured
from the rendered pixels were then compared with the encoder's own output: 85
elements, identical. A deliberately damaged copy decoded to nothing, which is what
proves the decoder was reading rather than agreeing. Encoder cases `MF100001`
(shortest) and `MF123456789012` (longest) both round-tripped.

**What it does not do yet.** The card is part of the customer's tracking view, so
the warehouse and admin modules show no barcode at all, and there is no print
stylesheet - nobody can print a label to stick on a parcel. That is recorded in
the README's known gaps rather than implied to work.

---
### 4.8 The administrator can now correct a parcel

Until this, an administrator could create a parcel and move it along the dock
workflow, and that was all: `PATCH`, `PUT` and `DELETE` on a parcel all answered
`404 No such endpoint`. A typo in a consignee name was permanent, and a parcel
could not be removed at all - only accounts could.

The Parcels module and six routes close that. Editing shares one validator with
registration (`validatePackageFields`), so the rules cannot drift between the two
paths that write the same columns. Deleting relies on the existing
`ON DELETE CASCADE` to take the checkpoints, and the audit line records how many
went with it. Re-keying cannot be a primary-key update - `package_history` has no
`ON UPDATE` - so it is insert-under-the-new-id, copy-the-checkpoints,
delete-the-old-row, inside one transaction.

**The trail rule, stated explicitly because it was a deliberate choice:**
checkpoints may be removed but never edited in place, a correction is
delete-and-re-add, and the removed text is written into the audit line verbatim.
The audit log stays append-only. Removing a checkpoint is the only action here
that destroys something, so its record has to live somewhere else - that
somewhere is the audit line.

`seq` was added to each checkpoint in the state payload so a single one can be
addressed. Position in the list would not do: a concurrent append shifts it.

**How this was checked.** A 43-assertion matrix against the running server, using
a throwaway parcel so no seeded record was touched:

| Check | Result |
| --- | --- |
| customer / warehouse on every new route | `403`, and warehouse delete `403` |
| admin edit, delete, re-key, status, add/remove checkpoint | `200` / `201` |
| pieces 0, weight 3000, malformed email, unknown status | `400` with the right message |
| re-key onto an existing ID / its own ID | `409` / `409` |
| re-key keeps every checkpoint and the field values | 2 of 2, `Consignee` intact |
| old ID after re-key | gone from state |
| delete reports the checkpoint count it removed | `2 checkpoints removed` |
| delete twice | second is `404` |
| audit lines | `Edited parcel (consignee, weight, handling)`, `Reassigned parcel from … to …`, `Corrected status (received to delivered)`, `Changed tracking ID from … to …`, `Removed checkpoint "…" at …`, `Deleted parcel (2 checkpoints removed)` |
| five seeded parcels and the customer's three | untouched |

Through the browser, as an administrator: the editor opened with every field
prefilled, a save reported `MF999010 saved (consignee, weight, handling, status)`
and the row changed, adding a checkpoint appended it, removing it dropped it,
re-keying to `MF999011` moved the editor and the barcode with the record, and the
two-click Delete was walked through both directions - first click armed the button
and left the parcel on the server, a click elsewhere disarmed it, the second click
removed it and the inventory fell back to five.

Three defects were found in this work by looking at the rendered page rather than
the code: the editor row had `display: grid` on the `<td>`, which took the cell out
of table layout and squeezed it to 190px; the table used a `.table-wrap` class that
has no styles in this project (the convention is `.scroll` with `.table--wide`);
and the padding rule meant to make the actions column fit lost the cascade to
`.table th`, which sits later in the stylesheet at equal specificity. A fourth was
wording: a re-key reported "saved with no field changes", which hid the loudest
change on the screen. All four were fixed and re-checked.

**What it does not do.** The dock still has no Parcels screen, so the warehouse
cannot correct a record - those powers are administrator-only by request. (It
does now have a barcode and a way to receive one: see below.) The permission
matrix is still display-only, so parcels are gated by role like everything else.

### 4.9 Scan to receive at the dock / 掃碼收貨

The warehouse screen used to show no label and offered no way to record that a
parcel had arrived; receiving was the manual form or nothing. Both gaps are now
closed on the Inbound screen: the recent-inbound table carries a compact Code 128
copy of each parcel's label, and a **Scan to receive** panel sits above the
manual form.

A USB or Bluetooth scanner is a keyboard. It types the tracking ID and sends
Enter, which submits the panel's form; typing the ID by hand does the same, so
the screen works with no scanner attached. The scan field takes focus when the
screen opens, otherwise the first label of the day would be typed into the
manual registration form underneath it.

The dock also has a real camera path: **Open camera** in the same panel starts
`getUserMedia` with the rear camera preferred and shows a viewfinder. The
browser bundled here has no `BarcodeDetector`, so frames are decoded with the
same 107-entry Code 128 table that draws the labels. The check symbol is
verified before an ID is accepted, a bad fit is rejected rather than guessed,
and the decoder measures each symbol's module width separately so a label held
at a slight angle still reads. Close camera stops every track, cancels the
frame loop and returns focus to the manual field; Escape does the same.

Camera permission is only available on a secure origin. `http://127.0.0.1:3000`
works; a plain-HTTP LAN address from `share.bat` does not, and the panel says so
instead of showing a dead viewfinder. The single-file shell had to grant the
camera to its iframe (`allow="camera"`), or the same code failed there while it
worked on `/console.html`. The write behind all three paths is
`POST /api/packages/:id/receive`:

- **Accepted only while the parcel is still inbound.** `received` and `stored`
  may be scanned. `loaded`, `departed`, `out` and `delivered` are refused with
  `409`, because a scan at the dock cannot pull a parcel back out of a truck.
- **It writes three things in one transaction:** status `received`, the
  checkpoint `Package received at the dock` at `Kwai Chung T4`, and the audit line
  `Received parcel by barcode scan`.
- **The customer notification is derived, not copied.** Notifications are built
  from each parcel's checkpoints, so the new checkpoint *is* the notification.
  There is no second table that could disagree with the history.
- **A double scan is idempotent.** If the last checkpoint is already the scan
  line, the route returns the current state with `already: true` and writes
  nothing, so one parcel read twice does not produce two notifications.

**How this was checked.** The Playwright suite is now 7/7. The barcode test
registers a parcel, signs in as the warehouse, confirms the compact label is in
the recent row, scans the ID, and asserts the status, the checkpoint text and
the place on the server. It then scans again and asserts the history length did
not change, and finally signs in as the customer in a second browser context
and finds `<id> Package received at the dock` on the Notifications screen. The
camera test overrides `getUserMedia` with a canvas stream painted from the
label's own `<rect>` bars: it opens the modal, checks Close camera releases the
viewfinder and restores focus, then shows the label and asserts the decoded ID
receives the parcel. The same flow was walked through the running page for the
screenshots: the table label, the success line, and the customer's notification.

The suite also deletes the parcels it created, tracked by the tracking ID each
test generates, so repeated runs no longer fill the demo database with test rows
or leave the customer with dozens of unread notices. The admin-edit test now
creates its own parcel instead of editing whichever row sorted first; the old
version renamed a seeded demo record on every run.

---
## 5. Bugs and holes fixed / 修正咗嘅問題同漏洞

Ordered by how much damage they could do, not by when they were fixed. "Found
by" is included because a defect nobody can explain the discovery of is a defect
nobody can regress-test.

| # | What was wrong | Found by | Fixed by | Checked by |
| --- | --- | --- | --- | --- |
| 1 | **`#/console?role=admin` had no password.** The console read a role out of the query string and rendered the administrator console for it. As a UI demo that was a toy; the moment a database sat behind it, it was an open door to every record and every account. | reading the original console's `VIEWS[wanted]` branch | the console asks `/api/session` who is signed in and navigates to sign-in when there is nobody; `role` in the query string does nothing | `?role=` and `VIEWS[wanted]` are 0 occurrences in the shipped pages; the signed-out probe of `/api/session` answers `401 {"error":"Sign in to continue."}` |
| 2 | **Any user could make themselves an administrator.** The session was a JSON blob in `localStorage` (`mf-session`) that the page wrote after comparing a password to a constant in its own source. Devtools, three lines, administrator. | the original's own header comment ("this is the interface those calls would feed") | server-side sign-in; the session is an opaque token in an `HttpOnly` cookie the page cannot read, and the role is re-read from the `users` table on every request | two signed-in clients, one demoted by the admin, is refused on its next request (the role is not cached in the token) |
| 3 | **The demo passwords were in the page source.** `nadia@example.com` / `parcel2026`, `ops.dock@meridian.example` / `dock4471`, `admin@meridian.example` / `admin2026` were three constants in `site/index.html`, shipped to every visitor. | reading `var ACCOUNTS` in the original | passwords left the pages (0 occurrences) and live as scrypt hashes with a per-password salt in the `users` table; the seed still knows them, which is unavoidable for a demo | `parcel2026` / `dock4471` / `admin2026` count in `site/`: 0 |
| 4 | **Two people editing overwrote each other.** The whole document was one JSON value: whoever wrote last replaced everything, including work they had never seen. | the store's shape — 12 `writeStore()` call sites, one document | every write calls a route and adopts the authoritative state the server returns, so the client never merges; the database is the single source | two clients at once: 16/16 concurrent writes landed (all `201`), the row count matched exactly, no lost update |
| 5 | **Suspending an account only suspended it in *your* browser.** `toggleUser`, `changeRole` and the audit trail were local: the record changed for the person who clicked, and nowhere else. | reading `toggleUser` in the original (`u.active = !u.active; writeStore();`) | the account actions became API writes; suspending now deletes that account's sessions, so it is refused at the next request | admin suspends an account → that account's live session answers `401`; a signed-out request answers `401` |
| 6 | **The interface made a claim that had stopped being true:** the footer said "Demo build. Records live in this browser only." | reading the footer while wiring the database | rewritten to "Records are stored server-side in SQLite." | the stale sentence is absent from the built file; the new one is present |
| 7 | **`-Stop` could kill a server on the wrong port.** `logs\server.pid` recorded a pid and no port, so `start.ps1 -Stop -Port 9999` (a port with nothing on it) fell back to the recorded pid and killed the server that was happily serving 3000. | regression-testing `stop.bat` with an unused port — the log read `Stopping node (PID 30088) ... Stopped. Port 9999 is free.` | the record became `<pid> <port>`; whoever is listening on the requested port is the only authority, and the recorded pid is used only when the recorded port matches | with a server on 3000: `stop.bat 9999` answers `Nothing to stop: no node server is listening on port 9999.` and 3000 keeps running; `stop.bat` alone stops 3000 and says so |
| 8 | **The patch script could apply two of its own edits twice.** Two of the new account replacements still matched after being applied, which violates the tool's documented contract ("re-running it on an already-patched file fails loudly rather than doubling the change"). | running `patch-console.mjs` a second time on purpose, and reading which entries reported a match | both anchors were extended so the text they match disappears once applied | replayed from `.orig` → the result is byte-identical to the hand-checked file; a second run reports `PATCH FAILED, nothing written:` with **all 15** entries at `found 0` |
| 9 | **The documented build step did not exist.** `build-single.mjs` is named in the README's layout and is the only thing that writes `public/meridian.html`, which is what `/` serves. It was missing, so the single-file build could not be regenerated and would have quietly drifted from `site/`. | comparing the README's layout against the directory | the script was reconstructed from `tools/shell.template.html` and the format the built file already used | running it against unchanged sources reproduces the existing `public/meridian.html` **byte for byte** (341,548 bytes, 97 lines, `identical: true`), which is what proves it is the same build the project was made with |

<details>
<summary>中文摘要：同一個表，逐項一句（廣東話）</summary>

| # | 問題 | 而家點做 | 點證實 |
| --- | --- | --- | --- |
| 1 | 網址加 `?role=admin` 就開到管理員畫面，完全唔使密碼 | 主控台先問 `/api/session` 邊個登入咗；冇人就跳去登入頁，查詢字串嘅 `role` 冇作用 | 成品頁面 `?role=`／`VIEWS[wanted]` 出現 0 次；未登入問 `/api/session` 回 `401` |
| 2 | 任何使用者都可以令自己變管理員（改 `localStorage` 三行就得） | 伺服器端登入；session 係睇唔到嘅 `HttpOnly` cookie，角色每次請求都重新查 `users` 表 | 被管理員降級嘅另一個已登入客戶端，下一次請求即刻被拒 |
| 3 | 示範密碼寫死喺頁面原始碼，會送去俾每個訪客 | 密碼離開頁面（0 次），只存加鹽 scrypt 雜湊喺 `users` 表 | `site/` 內 `parcel2026`／`dock4471`／`admin2026` 出現 0 次 |
| 4 | 兩個人同時改，最後寫入嗰個蓋掉所有人嘅工作 | 每次寫入都經 API，客戶端直接採用伺服器回傳嘅權威狀態 | 兩部機同一秒各寫 8 條，**16/16 成功**，獨立點算列數吻合，冇遺失更新 |
| 5 | 「停用帳號」只喺自己部機生效 | 帳號操作變成 API 寫入；停用會刪走該帳號所有 session | 停用之後，該帳號下一個請求回 `401` |
| 6 | 頁尾寫住「記錄只存在呢個瀏覽器」，已經唔成立 | 改成「Records are stored server-side in SQLite.」 | 成品檔案已無舊句、有新句 |
| 7 | `-Stop` 會殺錯 port 嘅 server（記錄只有 PID 冇 port） | 記錄改成 `<pid> <port>`，以「邊個聽緊呢個 port」為唯一依據 | 3000 有 server 時 `stop.bat 9999` 只回報 9999 冇嘢，3000 繼續行 |
| 8 | Patch 工具會重複套用自己兩項改動 | 延長兩個 anchor，套用之後就唔再命中 | 第二次執行回報 `PATCH FAILED, nothing written:`，15 項全部 `found 0` |
| 9 | 文件講嘅 `build-single.mjs` 根本唔存在 | 依 `tools/shell.template.html` 同原本格式重建 | 對未改過嘅來源重跑，**341,548 bytes 逐位元相同** |

</details>

Two smaller things worth recording, because they look like bugs and are not:

- **The ~1.1s "checking credentials" delay** in the sign-in page is deliberate
  presentation (the scan bar needs long enough to read as work happening). It is
  kept, but the real request now runs beside it and the slower one wins.
- **`data/meridian.db` is not encrypted at rest**, and the sign-in route has no
  rate limiting. Both are open items in the README, not defects that were fixed.

---

## 6. How each claim in this file was checked / 每項講法點樣驗證

The rule followed throughout: a claim in the log book is worth what the check
behind it is worth, so the check is written down next to the claim.

### 6.1 The pages still compile

Not a browser test — a syntax test, which catches the mistake a hand edit
actually makes. Every `<script>` block in every page is compiled with
`new vm.Script()`: `index.html` 5 blocks, `console.html` 4, `network.html` 3, all
compile, no syntax error.

### 6.2 The console edit pipeline

| Check | Result |
| --- | --- |
| `node tools/patch-console.mjs` replayed from `site/console.html.orig` | 15 of 15 replacements applied; the "nothing from the old storage layer survives" assertions passed |
| Leftover `localStorage` in the patched page | only `mf-theme` (the theme preference), unchanged from before |
| The replay's output vs. the version this log book describes | **byte for byte identical** (95,667 bytes, 2,397 lines) |
| Running the patch script a second time | `PATCH FAILED, nothing written:` — all 15 entries report `expected 1 match, found 0` |

### 6.3 The single-file build

| Check | Result |
| --- | --- |
| `node build-single.mjs` against unchanged sources | reproduces the existing `public/meridian.html` exactly: 341,548 bytes, 97 lines, `identical: true` |
| After the account change | 345,812 bytes (+4,264, exactly the base64 growth of a console that went from 92,471 to 95,667 chars) |
| Each embedded page vs. its source file | `signin` 103,512 chars, `console` 95,667, `network` 57,547 — all three decode to the same bytes as `site/` |
| The first byte that differs from the pre-change build | inside the console payload, exactly at the new `pendingDelete` line |

### 6.4 Two people using one server at the same time

| Check | Result |
| --- | --- |
| warehouse and customer sign in at once | `200` / `200` |
| the same account signs in from a second browser | second sign-in `200`; **both** tokens still valid (`200` / `200`) |
| warehouse registers a parcel, customer reads | register `201`; the customer's next read contains the new tracking ID |
| 5 writes and 5 reads interleaved | `201,200,201,200,201,200,201,200,201,200` — no failures, no `500` |
| two separate processes, 8 writes each, same second | **16 of 16 writes `201`**; an independent count of the database found all 16 |
| two clients claiming the same tracking ID | first `201`, second `400 already registered` |
| a foreign `Origin` on a write | `403` |
| a wrong password | `401` |

### 6.5 Reset password, end to end

| Check | Result |
| --- | --- |
| `POST /api/users/:id/password` with no body | `200`, a fresh 12-character one-time password, different from the old one |
| sign in with the old password | `401` |
| sign in with the issued password | `200` |
| the session the reset invalidated | `401` |
| a supplied password of 5 characters | `400 A password needs at least 8 characters.` |
| a supplied password of 19 characters | `200`, and no one-time password handed back |
| a warehouse account calling it | `403` |
| an account that does not exist | `404` |
| audit trail | `Issued a new password` / `Changed password`, with the admin's name and the target's email |

### 6.6 Delete account, end to end

| Check | Result |
| --- | --- |
| deleting the account you are signed in with | `409 That is the account you are signed in with. Sign in as another administrator to delete it.` |
| deleting with nobody signed in | `401` |
| a warehouse account calling it | `403` |
| deleting an account with one parcel registered to its address | `200`, `parcelsKept: 1`; the account is gone from the list |
| that account's session afterwards | `401` |
| that parcel afterwards | still in the inventory |
| deleting it again / resetting its password | `404` / `404` |
| audit trail | `Deleted account \| temp-…@example.com (1 parcels kept)` |

### 6.7 Serving and sharing

| Check | Result |
| --- | --- |
| `GET /` on loopback | `200`, 345,812 bytes |
| `GET /` on the machine's LAN address | `200`, 345,812 bytes |
| `GET /api/health` | `200 {"ok":true,"users":8}` |
| signing in and reading state over the LAN address | `200`, with the session cookie set and accepted |
| the share archive | 358,306 bytes, 17 entries, including `build-single.mjs`, `stop.bat` and the current build |

### 6.8 What was *not* checked

- **No browser was driven by a machine.** The account buttons were not clicked by
  a test; the evidence for them is that the page compiles (§6.1), the markup and
  handlers are present in both `site/console.html` and the file the server
  actually serves (§6.3), and both endpoints behind them were exercised over HTTP
  (§6.5, §6.6). Clicking them once by hand is the remaining step.
- **Suspension after this build's changes.** Its two mechanisms (`active` re-read
  on every request, sessions deleted) were exercised through reset and delete,
  but suspension itself was not re-run as its own test in this pass.
- **The last active administrator cannot be deleted** is true but currently
  unreachable: the caller is always an active administrator, so excluding the
  target always leaves at least one. What actually protects the last
  administrator is the rule against deleting the account you are signed in with.
  The extra guard is kept as defence in depth.

---

## 7. Deliberately left alone / 刻意唔改嘅部分

Kept as they were, with the reason, so a future reader does not "fix" them by
accident:

- **The reduced-motion shim** in `site/index.html` (it rewrites
  `window.matchMedia` so the interface can be demonstrated without animation). A
  product decision, not a bug.
- **The ~1.1s sign-in delay** — presentation for the scan bar.
- **No modal dialogs anywhere.** This is why deleting an account asks with the
  button itself rather than a `confirm()`.
- **The permissions matrix is displayed but not enforced.** Every route checks a
  role, not the matrix; toggling a permission changes what the Permissions screen
  shows and nothing else.
- **No CSRF token** — only `SameSite=Lax` plus the `Origin` check on writes.
- **`Secure` is set on the cookie only behind HTTPS**, because a cookie that
  silently does not stick on `http://localhost` is worse than a missing flag on a
  loopback origin.

## 8. Still open / 仲未搞掂嘅事

- **Nobody can change their own password.** An administrator can reset anyone's;
  there is no self-service route and no reset by email (there is no mail delivery
  in this project).
- **No rate limiting** on `POST /api/session`, so nothing slows a
  password-guessing loop beyond scrypt's own cost.
- **The database file is not encrypted at rest.**
- **Deleting an account keeps its parcels**, which is deliberate, but means an
  inventory can outlive the account that owned it and be reachable by a later
  account that reuses the same address.

## 9. Running it, and rebuilding it / 點樣開、點樣重建

```bash
node server/server.mjs          # or .\start.ps1  /  double-click start.bat
```

Then open the printed URL and sign in with a seeded demo account (the README has
the table; the passwords are seed input and scrypt hashes now, not constants in
the pages).

Rebuilding after an edit:

```powershell
# change the pages under site/, then:
node build-single.mjs           # rewrites public/meridian.html

# to replay the console's asserted edits from the pristine copy:
Copy-Item site\console.html.orig site\console.html -Force
node tools\patch-console.mjs
# the barcode stage anchors on text the console stage produced, so it runs second
node tools\patch-barcode.mjs
# the parcel module anchors on markers the console stage produced, so it runs after
node tools\patch-packages.mjs
node build-single.mjs
```

File map for the parts this log book talks about:

```
site/                  the three source pages (the source of truth)
  *.html.orig          the pristine copies a patch replays from
tools/
  patch-console.mjs    the asserted edit script for the console
  patch-signin.mjs     the asserted edit script for the sign-in page
  patch-barcode.mjs    the asserted edit script for the Code 128-B labels
  patch-packages.mjs   the asserted edit script for the administrator's Parcels module
  shell.template.html  the shell the single file is built into
build-single.mjs       site/ -> public/meridian.html   (restored, see §5 row 9)
start.ps1 / start.bat  start it, optionally detached
stop.bat               stop the server; the tunnel keeps running
share.bat              the same server, bound to the network (§4.6)
status.ps1 / status.bat what is running, every link to send, what to do next
tunnel.ps1 / tunnel.bat a Cloudflare quick tunnel; prints the public link
tunnelStop.bat         stop that tunnel; the server keeps running
server/
  server.mjs           static files + the JSON API
  db.mjs               schema, migration, seed, scoped queries
  auth.mjs             scrypt hashing, session tokens, token fingerprints
data/meridian.db       created and seeded on first run
LOGBOOK.md             this file: Cantonese quick read, then the full record
變更報告-廣東話短版.md   the one-page summary for non-technical readers
```

---

## 10. Why the server / 為咩要伺服器

Added because it is the first question a reader asks: the interface looks the
same, so what did the server buy?

**Not features — trustworthiness.** The server does not make the app *do* more;
it makes what the app *claims* true.

| What it buys | Without a server |
| --- | --- |
| **Real authentication** — scrypt hashes, an `HttpOnly` cookie, the role re-read from the database on every request | the passwords are constants in the page source; a session is three lines of devtools; `?role=admin` opens the administrator console |
| **One shared dataset** — two machines, two people, one warehouse | each browser is its own universe: the warehouse registers a parcel and the customer's machine never sees it |
| **Data integrity** — transactions, a unique tracking ID, an audit trail the server writes | all of it is client-side and forgeable |
| **Account administration that means something** — suspend, change role, reset password, delete | "suspending" someone changes your own screen and nothing else |
| **Data that outlives the browser** — clearing site data does not erase the records, and the database is a file that can be backed up or sent | one "clear browsing data" and everything is gone |

**What it costs.** The single file is no longer a standalone demo: opened from
`file://` the interface renders, but signing in reports *"The server is
unreachable. Start it with `node server/server.mjs`, then reload."* — `fetch` and
cookies need an origin. That is the real price of the change. On top of it: Node
22.5+ has to be installed; there are 47,181 bytes / 1,204 lines of extra code in
three files, with no third-party dependencies at all (only Node built-ins — no
`package.json`, no `node_modules`); a machine has to be running it; and there is
one more layer to explain.

**How to decide.** For a click-through UI demo the original single file is
better: no install, works offline, one file to send. The server is needed when
the brief asks for server-side verification and hashed passwords, when the
demonstration spans two machines, or when an administrator is expected to really
suspend and delete. It is not all-or-nothing: this build ships both, and running
it needs no internet at all — everything is on `localhost`, the fonts are base64
inside the pages, and there is no CDN anywhere.

**The conclusion.** Six of the nine defects in §5 — the back door, the
self-appointed administrator, the passwords in the page, the overwritten work,
the suspension that suspended nothing, and the interface's false claim — existed
*because the state and the authority lived in the client*. Without a server none
of them can be fixed. That is what the server bought.




