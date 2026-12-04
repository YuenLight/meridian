# Meridian Freight — database-backed build

Repository: <https://github.com/YuenLight/meridian>

The single-file `meridian.html` demo, wired to a real database with real
server-side authentication. The console no longer keeps its records in
`localStorage`: they live in SQLite, behind an API, and a role is something the
server decides rather than something the browser asserts.

`LOGBOOK.md` is the single change history: a Cantonese quick-read at the top,
then the full technical record in English — what changed from the original
single file, what was added, what was fixed, and how each claim was checked.
`變更報告-廣東話短版.md` is the one-page Chinese summary for readers who do not
write code. `BUGFIX-REPORT.md` is the bug-fix write-up with its screenshots.

## Run it

```bash
node server/server.mjs
```

That is the whole install — no dependencies, no build step, no `npm install`.
Open the printed URL (http://localhost:3000 by default). `PORT` and `HOST` are
honoured if set; `DATABASE` is not, but `MERIDIAN_DB` overrides the database
path.

The one prerequisite is Node 22.5 or newer — and on a machine that has none,
`start.bat` fetches a portable copy into `runtime\` on first run instead of
sending the person to nodejs.org: about 30 MB, unpacked in place, no installer and
no administrator, with the published SHA-256 checked first.

On Windows, `start.bat` — or `.\start.ps1` from a terminal — runs the same
command with the sharp edges filed off: it checks that node is new enough for
`node:sqlite`, waits for the socket to accept before opening the browser,
refuses to start a second copy on a port that already has a listener, and can
leave the server running after the window that started it closes
(`-Background`). That last one is the usual reason a working install answers
`ERR_CONNECTION_REFUSED`. `.\start.ps1 -Stop` — or a double-click on `stop.bat`
— stops it again.

**Not sure what is running?** Double-click `status.bat`. It prints whether the
server and the tunnel are up, which links are worth sending right now, and the one
thing to double-click if something is missing.

**On macOS there is nothing to double-click: `start.bat`, `start.ps1`, `stop.bat`,
`share.bat`, `status.bat`, `status.ps1`, `tunnel.bat`, `tunnel.ps1` and
`tunnelStop.bat` are the only Windows-only part of this project.** The server
itself is plain Node, so install it once and run the same command as above:

```bash
# once, either of these:
#   https://nodejs.org            -> the macOS .pkg installer
#   brew install node             -> or Homebrew, if you have it
cd /path/to/meridian             # tip: type "cd ", then drag the folder into Terminal
node server/server.mjs           # Control+C stops it
```

Then open the printed URL. What the Windows launchers do, spelled out for a Mac:

| On Windows | On macOS |
| --- | --- |
| `start.bat` | `node server/server.mjs` |
| `stop.bat` | Control+C in that Terminal window |
| `share.bat` (others on the same network) | `HOST=0.0.0.0 node server/server.mjs`, then send `http://<your-ip>:3000/` (`ipconfig getifaddr en0` prints the address) |
| `status.bat` | `netstat -an \| grep 3000` and `pgrep -fl cloudflared` |
| `tunnel.bat` (anybody, any network) | `brew install cloudflared` then `cloudflared tunnel --url http://127.0.0.1:3000` |
| `tunnelStop.bat` | Control+C in that `cloudflared` window — or `pkill cloudflared` |

A Mac that is only *opening somebody else's link* needs none of this: Safari and
the link are enough. Only hosting wants Node.

The database is created and seeded on first run at `data/meridian.db`. It is
only seeded when the `users` table is empty, so restarting never duplicates or
resets anything. Delete the file to start over.

## Letting someone else open it

Two ways, answering two different questions.

**On the same network**, bind an address the network can reach instead of
loopback, then send the URL:

```powershell
.\start.ps1 -Bind 0.0.0.0 -Background
ipconfig                      # the IPv4 address of the adapter you are using
```

`start.bat` deliberately stays on loopback — that is the safe default for a
machine that only you use. `share.bat` is the same thing with the network bind,
and prints the addresses to send.

**On a different network**, the other person installs nothing: put the app on the
internet through a Cloudflare quick tunnel and send the link.

```powershell
.\start.ps1 -Background        # the server has to be running first
.\tunnel.ps1                   # prints https://<random>.trycloudflare.com
.\tunnel.ps1 -Stop             # when the demonstration is over
```

Or double-click `tunnel.bat` to start it and `tunnelStop.bat` to stop it — from a
terminal, `tunnel.bat stop` is the same thing. Two things to know: the link is new
on every start, because a quick tunnel takes no account, and it only works while
this PC is awake with the server running. Everything is still one database on this
machine; the tunnel only changes how it is reached.

They open `http://<that-address>:3000/`. The same-origin check compares the
`Origin` header with the `Host` header, so signing in from an IP address works
exactly as it does from `localhost`; the cookie just lacks `Secure`, which is
correct on plain `http`. Windows Firewall asks the first time node listens on a
network interface — if that prompt was dismissed, the inbound rule has to be
added by hand from an elevated prompt:

```powershell
netsh advfirewall firewall add rule name="Meridian dev 3000" dir=in action=allow protocol=TCP localport=3000
```

**On their own machine**, send the folder. Leave `data/` and `logs/` out of
what you send: `openDatabase()` creates the directory and seeds the database on
first run, so the copy starts clean and independent of yours. They need Node
22.5 or newer, then `start.bat` — still no `npm install`. The demo sign-in
details below are seeded in their copy too.

## Sign in

| Role | Email | Password |
| --- | --- | --- |
| Customer | `nadia@example.com` | `parcel2026` |
| Customer | `marco@example.com` | `parcel2026` |
| Warehouse | `ops.dock@meridian.example` | `dock4471` |
| Warehouse | `night.dock@meridian.example` | `parcel2026` |
| Admin | `admin@meridian.example` | `admin2026` |

These are seeded **demo** passwords: they exist in `server/db.mjs` as the seed
input and in the database as scrypt hashes. They are no longer in the pages
themselves. Change them, and the seed, before this is used for anything real.

`priya@example.com` and `sam@example.com` also exist (`parcel2026`); `sam` is
seeded suspended, which is useful for testing that an inactive account is
refused.

## What changed, and why

The original file was honest about what it was. Its own header said:

> None of this is authentication or a database. The requirements document asks
> for server-side verification and hashed passwords; this is the interface those
> calls would feed.

That seam is what this build fills in. Three things were replaced:

**The store.** `readStore()` and `writeStore()` wrote a whole JSON document to
`localStorage` under `mf-state-v1`. Every mutation now calls a route and adopts
the state that comes back, so the client never merges and two people editing at
once cannot overwrite each other.

**The session.** It used to be a JSON blob in `localStorage` under `mf-session`,
which meant any user could open devtools, type themselves a new one, and be an
administrator. It is now an opaque token in an `HttpOnly` cookie that the page
cannot read, and the API re-reads the caller's role from the `users` table on
**every request** — so demoting or suspending an account takes effect on the
next click rather than whenever a session happens to expire.

**The sign-in check.** `checkCredentials()` compared the submitted password
against a constant in the page source and then wrote its own session. It now
posts to `/api/session` and lets the server decide.

### The `?role=admin` backdoor

The old console read a role out of the URL:

```js
var wanted = new URLSearchParams(window.__mfSearch).get("role");
if (wanted && VIEWS[wanted]) return { role: wanted, ... };
```

`#/console?role=admin` opened the administrator console with no password at all.
As a demo of a UI that was harmless; with a database behind it, it was an
open door. The console now asks `/api/session` who is signed in and navigates to
the sign-in page when there is no answer. `role` in the query string does
nothing.

## The API

| Method | Route | Who |
| --- | --- | --- |
| `POST` | `/api/session` | anyone (sign in) |
| `DELETE` | `/api/session` | anyone (sign out) |
| `GET` | `/api/session`, `/api/state` | any signed-in user |
| `POST` | `/api/packages` | warehouse, admin |
| `POST` | `/api/packages/:id/receive` | warehouse, admin (barcode scan) |
| `POST` | `/api/packages/:id/load` · `/depart` | warehouse, admin |
| `POST` | `/api/packages/load-all` · `/depart-all` | warehouse, admin |
| `PATCH` | `/api/packages/:id` | admin |
| `DELETE` | `/api/packages/:id` | admin |
| `POST` | `/api/packages/:id/rekey` · `/status` · `/history` | admin |
| `DELETE` | `/api/packages/:id/history/:seq` | admin |
| `POST` | `/api/users` | admin |
| `POST` | `/api/users/:id/toggle` · `/role` · `/password` | admin |
| `DELETE` | `/api/users/:id` | admin |
| `POST` | `/api/permissions` | admin |
| `POST` | `/api/reads` | any signed-in user |

Roles are declared per route and default to deny: a route that does not name its
roles rejects everyone. All validation the form did — the tracking-ID pattern,
pieces 1–999, weight 0.1–2000 kg, unique email — is re-checked on the server, so
a hand-rolled request cannot skip it.

Every write returns the authoritative state, which is what the client renders.

## Barcodes

Each parcel's tracking card carries a real **Code 128 subset B** barcode of its
tracking ID, drawn as inline SVG — one `<rect>` per bar, at exact module widths,
with the ten-module quiet zone Code 128 requires and the ID in human-readable
form beneath it.

Before this, the card held a `.barcode` div painted with a
`repeating-linear-gradient`: identical stripes for every parcel, derived from
nothing, and `aria-hidden` so assistive technology skipped it. It made the label
look like a waybill without carrying a byte of data.

- The encoder is hand-written in `tools/patch-barcode.mjs` and lives in the page:
  the 107-entry pattern table plus the mod-103 check symbol. No dependency, in
  keeping with a project that has no `package.json`. A scanner rejects a smudged
  or truncated label instead of reading it as a different parcel, which matters
  when the ID is the only thing identifying a shipment.
- The bars are `#111` on a white plate in **both** themes, because a scanner needs
  dark bars against a light quiet zone; theme colours would paint pale bars on the
  dark surface.
- Verified by decoding, not by eye: the rendered SVG was rasterised and read back
  by an independent decoder, and the module widths matched the encoder exactly.

### Scanning at the dock

The **Inbound** screen opens with a *Scan to receive* panel, and the recent
inbound table carries a compact copy of each parcel's label. The scan field has
focus as soon as the screen opens, so the first label of the day does not land
in the manual registration form. There are three ways to read a label:

- **Open camera** — the dock's real scan path. It asks for camera permission,
  shows a viewfinder, and decodes Code 128 straight from the video frames with
  the same symbol table that printed the label. `BarcodeDetector` is absent from
  the bundled Chromium, so the decoder is hand-written and has no dependency.
  The modal has a **Close camera** button, and Escape closes it too.
- **USB or Bluetooth scanner** — it works as a keyboard: it types the ID and
  sends Enter, which submits the form.
- **Manual entry** — typing the ID and pressing Enter does the same thing, so
  the dock still works with no camera and no scanner.

Camera access needs a secure address: `http://127.0.0.1:3000` or HTTPS. The LAN
`share.bat` address is plain `http://192.168.x.x`, where browsers refuse
`getUserMedia`; the panel says so and the manual field stays available. The
single-file shell grants camera permission to its iframe (`allow="camera"`).

`POST /api/packages/:id/receive` is the write behind it:

- **What it accepts.** A parcel that is `received` or `stored`. One already
  `loaded`, `departed`, `out` or `delivered` is refused with `409`, because a
  scan at the dock cannot pull a parcel back out of a truck.
- **What it writes.** Status `received`, the checkpoint *Package received at the
  dock* at *Kwai Chung T4*, and the audit line *Received parcel by barcode scan*.
- **What the customer sees.** Notifications are derived from checkpoints, so the
  new checkpoint becomes the customer's notification with no second table and no
  way for a notification to claim something the history does not say.
- **A double scan is safe.** If the last checkpoint is already the scan line, the
  route returns the current state with `already: true` and writes nothing, so a
  parcel read twice does not produce two notifications.

## Correcting a parcel

The dock moves a parcel along the workflow. The **Parcels** screen in the
administrator console corrects the record itself, which nothing could do before:
a typo in a consignee name was permanent and a parcel could not be removed at all.

| Power | Route | What it does |
| --- | --- | --- |
| Edit the record | `PATCH /api/packages/:id` | consignee, customer email, phone, destination parts (country / region / city / street 1 / street 2 / zip), pieces, weight, handling |
| Delete the parcel | `DELETE /api/packages/:id` | removes it and its checkpoints; the audit line says how many |
| Re-key the tracking ID | `POST /api/packages/:id/rekey` | keeps every checkpoint under the new ID |
| Correct the status | `POST /api/packages/:id/status` | sets it directly and writes a matching checkpoint |
| Add a checkpoint | `POST /api/packages/:id/history` | |
| Remove a checkpoint | `DELETE /api/packages/:id/history/:seq` | the removed text is kept in the audit line |

Three rules are deliberate:

- **Validation is shared, not copied.** Registration and editing call the same
  `validatePackageFields`, so a column cannot end up validated on one path and
  unchecked on the other.
- **A changed email is an ownership change.** Customer state is scoped by email,
  so editing it moves the parcel into another customer's view. That earns its own
  audit line rather than hiding inside "edited parcel".
- **The trail loses entries, never evidence.** Checkpoints can be removed — a
  correction is delete-and-re-add, never an in-place rewrite — and the removed
  text is written into the audit log. Audit rows are append-only.

The record also carries the optional fields added for the review: `phone`
(digits and `+ - ( )` only) and six destination columns beside the original
consolidated `destination`. Registration and editing accept either the six parts
or the old single string; when the parts are present the server rebuilds the
consolidated value from them. Existing rows keep their one-line destination and
are upgraded in place by migration v3.

Re-keying is the one action with a consequence outside the database: printed
labels carry the old ID and nothing can recall a sticker already on a box. It is
therefore behind its own route, its own audit line (`Changed tracking ID from … to
…`), and a warning in the interface.

## Security properties, and how they were checked

- **Passwords are hashed**, scrypt `N=16384 r=8 p=1`, one random salt each,
  stored self-describing as `scrypt$N$r$p$salt$key`.
- **No account enumeration**: a wrong password and an unknown email return the
  same status and the same message, and the hashing runs either way.
- **A customer only ever receives their own parcels.** The state the server
  builds for a customer is filtered by their own email, so the tracking screen
  cannot leak another consignee even if the client-side filter were removed.
- **Suspension and demotion bite immediately.** Sessions carry no role;
  suspending an account deletes its sessions.
- **The last active administrator cannot be demoted or deleted**, which would
  otherwise leave nobody able to grant the role back.
- **A new password invalidates the sessions it could have authorised** — every
  session for that account, except the administrator's own when they are
  resetting their own password, because signing the caller out with their own
  click would make the button unusable.
- **An account cannot be deleted with the session that is deleting it**, so an
  administrator cannot remove the account they are signed in as.
- **State-changing requests are same-origin checked** against the `Origin`
  header, on top of the `SameSite=Lax` cookie.

## Deliberately left alone

**The reduced-motion shim.** `site/index.html` rewrites `window.matchMedia` so
`prefers-reduced-motion` always answers "no preference", which is a deliberate
owner decision documented in the file itself. It conflicts with the
`frontend-design` skill installed in this workspace, which asks for reduced
motion to be respected. It is a product decision, not a bug, so it was not
changed — but it is worth knowing about.

**The demo credentials note** on the sign-in page names the three accounts and
points here for the passwords. It no longer prints them.

## Known gaps

Not done, and worth knowing before this grows:

- **Rate limiting is in memory.** Five failed sign-ins for the same email from
  the same address block further attempts for 15 minutes, and a successful
  sign-in clears the count. A restart forgets the counts, which is acceptable
  for a brake but would not be for an audit trail.
- **Nobody can change their own password.** An administrator can choose one
  when creating an account or set one later from the Users screen (leaving the
  field blank still issues a random one-time password). There is still no
  self-service flow and no reset by email, because there is no mail delivery in
  this project.
- **Deleting an account does not delete its parcels.** Freight records are keyed
  by the customer's email address rather than by the account, so an inventory
  of a deleted account stays in the stock list — reachable by warehouse and
  admin, and by a later account that reuses the address.
- **Sessions are not rotated** on privilege change (they are dropped, which is
  stricter but signs the person out).
- **The `permissions` table is displayed but not enforced.** Every route checks a
  role, not the permission matrix. Toggling a permission changes what the
  Permissions screen shows and nothing else. Making it real means checking the
  matrix per module instead of the role list in `ROUTES`.
- **No CSRF token**, only `SameSite=Lax` plus an `Origin` check.
- **`Secure` is set only behind HTTPS.** On `http://localhost` the cookie omits
  it, because a cookie that silently does not stick is worse than one missing a
  flag on a loopback origin. Behind TLS it is added automatically.
- **The database file is not encrypted at rest.**
- **There is no print stylesheet.** The warehouse table and the tracking card both
  carry a real label that can be scanned from the screen, but printing one to
  stick on a parcel still has no dedicated layout.
- **The permission matrix still does not cover parcels.** The new Parcels module
  is gated by role like every other route, not by the matrix, which stays
  display-only.
- The sign-in page still caps its "checking" animation at ~1.1s of deliberate
  delay, kept from the original for the scan-bar effect.

## Layout

```
LOGBOOK.md              the change history: Cantonese quick-read, then the full
                        record of what was added, fixed and how it was checked
變更報告-廣東話短版.md   one-page Chinese summary for non-technical readers
BUGFIX-REPORT.md        the bug-fix write-up, with the screenshots it refers to
playwright-test/        the browser suite: 7 tests, including scan-to-receive
build-single.mjs        rebuilds public/meridian.html from site/
start.ps1               one-click start and stop: node check, port check,
                        browser opened once the socket accepts
start.bat               double-click wrapper for start.ps1
stop.bat                double-click stop, for the detached server
share.bat               start it on the network so others can open a link
status.ps1 / status.bat what is running now, and what to do next
tunnel.ps1 / tunnel.bat internet link through a Cloudflare quick tunnel
tunnelStop.bat          double-click to stop that tunnel, server untouched
site/                   the three source pages, the source of truth
  index.html            sign-in          (+ .orig, the pristine copy)
  console.html          the console      (+ .orig)
  network.html          pickup network
server/
  server.mjs            static files + API, zero dependencies
  db.mjs                schema, migrations, seed, scoped queries
  auth.mjs              scrypt hashing and session tokens
tools/
  patch-console.mjs     asserted edits that rewired console.html
  patch-signin.mjs      asserted edits that rewired index.html
  patch-barcode.mjs     asserted edits that gave the console real barcodes
  patch-packages.mjs    asserted edits that gave admin the Parcels module
  shell.template.html   the single-file shell, recovered from the old build
data/meridian.db        created on first run
```

### Why the edits are scripts

`site/*.html` are 2,400-line files with base64 fonts in them, so a hand edit can
miss silently. `tools/patch-*.mjs` apply every change through a replacement that
must match **exactly once**, and then assert that nothing from the old storage
layer survives. If a marker moves, they fail loudly and write nothing. Running
one twice fails rather than applying the change twice. The `.orig` files are the
pristine extracted pages, so a patch can always be replayed from clean.

After a server-side change, delete `site/*.html` and replay the patches against
the `.orig` copies, then rebuild — in dependency order, because each script
anchors on text the previous one produced:

```bash
cp site/console.html.orig site/console.html
node tools/patch-console.mjs     # storage layer -> API
node tools/patch-barcode.mjs     # decorative stripes -> Code 128-B
node tools/patch-packages.mjs    # admin gets the Parcels module
node build-single.mjs
```

### Why one file still exists

`public/meridian.html` is the single-file build: the three pages base64-encoded
into a shell that mounts them in an iframe. It is rebuilt by `build-single.mjs`
and is what `/` serves once it exists. The iframe uses `srcdoc`, which inherits
the parent's origin, so a page inside it is same-origin with the API and its
`fetch` carries the session cookie — verified in a browser rather than assumed.

`/index.html`, `/console.html` and `/network.html` also serve the three pages
directly, without the shell.
