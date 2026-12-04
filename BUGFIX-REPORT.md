# System validation — bug fix report

**Date:** 6 November 2026
**Updated:** 14 November 2026
**Source of findings:** `System Validation.docx.pdf`
**Project:** Meridian Freight — database-backed build

This document records what was fixed, how each PDF item was handled, what was
verified, and what remains. It is the written companion to the change summary
given in chat.

---

## 1. Summary

The PDF contains 16 items: 7 marked 重要 (important), 8 marked 非重要
(optional), and 2 counted as “mentioned before”.

| Result | Count |
| --- | --- |
| Fully fixed | 15 |
| Partially fixed | 0 |
| Not implemented | 1 |

All seven important items are fixed. The three optional items that were left
open after the first pass (consignee split, contact phone, detailed destination)
are now implemented. Migration v3 adds the new columns automatically, so an
existing database upgrades on the next start.

---

## 2. Item-by-item status

### Sign in

| # | PDF item | Priority | Status | What changed |
| --- | --- | --- | --- | --- |
| 1 | Email should not be prefilled | Important | Fixed | The field is cleared on load and on every tab change |
| 2 | “Those details do not match an account” in the wrong place | Important | Fixed | The duplicate line under the Sign in button is gone; the message appears only under the password field |
| 3 | Add an attempt limit or a forgot-password option | Mentioned | Fixed (attempt limit) | Five failures for the same email + address in 15 minutes return HTTP 429 |
| 4 | Do not reveal the account type | Important | Fixed | A valid sign-in always opens the account’s own console; no “admin account, not customer” message |

Forgot-password was not added because the project has no mail delivery. The PDF
allowed either control.

### Parcel

| # | PDF item | Priority | Status | What changed |
| --- | --- | --- | --- | --- |
| 1 | Move “Mark all as read” to the top | Optional | Fixed | The button now sits in the notifications panel header |

### Warehouse operator

| # | PDF item | Priority | Status | What changed |
| --- | --- | --- | --- | --- |
| 1 | Tracking ID accepts upper/lower case; duplicate ID check | Optional | Fixed | Input is upper-cased as typed; the server already normalises and refuses duplicates |
| 2 | Split consignee into given / middle / surname; reject digits | Optional | Fixed | Registration and the admin editor take three fields; the server stores one consolidated string; digits are refused |
| 3 | Add a contact phone number | Optional | Fixed | `packages.phone` column, form fields in registration and editing, validated to digits and `+ - ( )` |
| 4 | Break destination into country / region / city / street lines / zip | Optional | Fixed | Six `packages` columns and six form fields; the consolidated `destination` string is kept for display and legacy payloads still work |
| 5 | Handling should be multi-select with more tags | Optional | Fixed | Fragile, Cold, Dangerous Goods and Keep Upright checkboxes; stored as a set and rendered as separate chips |

### Admin

| # | PDF item | Priority | Status | What changed |
| --- | --- | --- | --- | --- |
| 1 | Two-factor authentication | Optional | Not implemented | Needs an authenticator enrolment flow, QR code and recovery codes |
| 2 | Removing all checkpoints makes the parcel disappear for the customer | Important | Fixed | The last checkpoint cannot be removed, and every screen tolerates an empty history |
| 3 | Admin can suspend themselves | Important | Fixed | The server refuses it with 409; the button is disabled on the signed-in row |
| 4 | Passwords are random-only | Important | Fixed | A password can be chosen when creating an account or with the Set password form; blank still generates one |
| 5 | Audit log needs a case ID per entry | Optional | Fixed | Each row shows `CASE-000042` |

### Server linking

| # | PDF item | Priority | Status | What changed |
| --- | --- | --- | --- | --- |
| 1 | One session per account | Optional | Fixed | A new sign-in deletes the account’s other sessions, so the older device is signed out |

---

## 3. Detailed changes

### 3.1 Sign-in page — `site/index.html`

**No prefill** (`site/index.html:1691`):

```js
els.accountId.value = "";
```

Selecting a role clears both the email and the password. Nothing is restored
from the previous session or left on a shared device.

**One error location** (`site/index.html:1773`):

```js
function reject(message) {
  els.status.textContent = "";
  els.status.removeAttribute("data-kind");
  els.passError.textContent = message;
  ...
}
```

Every rejection — wrong credentials, suspended account, throttled attempt — now
goes to `#pass-error`, directly under the password field. The status paragraph
under the button is left empty.

**No role disclosure** (`site/index.html:1832`):

```js
setStatus("ok", "Access granted. Opening your console.");
```

The previous branch compared `data.user.role` with the selected tab and told the
person which account type they had. It has been removed. The tabs still change
the field labels but no longer decide which console opens.

### 3.2 Sign-in throttling and single session — `server/server.mjs`

The throttle counts failures per email address and remote address:

```js
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
const loginFailures = new Map();
```

After five failures, sign-in returns HTTP 429 with the minutes remaining. A
successful sign-in clears the count. The store is in memory: restarting the
server forgets the counts.

A successful sign-in now ends the account’s other sessions (`server/server.mjs:311`):

```js
db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
```

### 3.3 Last checkpoint guard — `server/server.mjs:642`

```js
if (checkpoints <= 1) {
  return deny(res, 409, "A parcel must keep at least one checkpoint. Add the replacement first, then remove this one.");
}
```

The interface side was also hardened. `firstCheckpoint`, `lastCheckpoint`,
`firstAt`, `lastAt` and `when` (`site/console.html`) guard the customer card,
recent inbound table, departed list and stock list. A record that somehow has no
checkpoints shows “No checkpoints have been recorded yet” instead of crashing the
whole screen.

### 3.4 Self-suspension guard — `server/server.mjs:770`

```js
if (id === auth.user.id) {
  return deny(res, 409, "That is the account you are signed in with. You cannot suspend your own account.");
}
```

The same row’s Suspend button is disabled with an explanatory title. This mirrors
the existing rule that an account cannot be deleted with the session deleting it.

### 3.5 Chosen passwords — `server/server.mjs:736`

```js
const supplied = typeof body.password === "string" && body.password.length > 0 ? body.password : null;
if (supplied !== null && supplied.length < MIN_PASSWORD) {
  return deny(res, 400, `A password needs at least ${MIN_PASSWORD} characters.`);
}
const temporary = supplied ?? newToken().slice(0, 12);
```

The Create account form gained an optional Password field, and each user row has a
**Set password** form (`site/console.html:2028`). A blank field keeps the old
one-time-password behaviour. Setting a password still signs that account out
everywhere except the administrator’s own session when they are changing their
own.

### 3.6 Handling as a set — `server/server.mjs:92`, `site/console.html:1444`

```js
const HANDLING_TAGS = ["Standard", "Fragile", "Cold", "Dangerous Goods", "Keep Upright"];
```

`normaliseHandling()` accepts a tag, an array of tags, or the stored
comma-separated string, rejects unknown tags, and drops “Standard” when a real
tag is present. The value is stored as `"Fragile, Cold, Dangerous Goods"`, so the
column stays TEXT and existing single values remain readable.

The inbound form and the parcel editor use checkbox groups. `handlingTag()`
splits the stored value and renders one chip per tag. The Cold and Fragile stock
counters use `hasHandling()`.

### 3.7 Smaller fixes

- **Notifications** (`site/console.html:1710`): “Mark all as read” moved into
  `.panel__actions` in the header.
- **Tracking IDs** (`site/console.html`, input handler): `f-id`, `f-tracking` and
  `f-parcel-tracking` are upper-cased as typed, with the caret preserved.
- **Consignee digits** (`server/server.mjs:365`): names containing `0-9` return
  HTTP 400; accented letters are accepted.
- **Audit case IDs** (`server/db.mjs` and `site/console.html:2444`): audit queries
  return `id`, rendered as `CASE-` plus six digits.
- **Single session**: described above under 3.2.

### 3.8 Build and documentation

`public/meridian.html` was rebuilt with `node build-single.mjs`, so `/` serves the
updated pages. `README.md` had a stale “no rate limiting” gap; it now describes
the throttle and the new password flow.

### 3.9 Consignee split, contact phone and structured destination

**Schema (migration v3, `server/db.mjs`).** `packages` gained
`destination_country`, `destination_region`, `destination_city`,
`destination_street1`, `destination_street2`, `destination_zip` and `phone`. The
migration checks `PRAGMA table_info(packages)` first and adds only the missing
columns, so it upgrades a database that still looks like version 1 as well as the
version 2 database used during review.

**Consignee.** The inbound form and the admin editor post `consigneeGiven`,
`consigneeMiddle` and `consigneeSurname`. The server joins them, normalises the
spacing and stores the existing single `consignee` string:

```js
const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
if (parts.length === 2) return { given: parts[0], middle: undefined, surname: parts[1] };
return { given: parts[0], middle: parts.slice(1, -1).join(" "), surname: parts.at(-1) };
```

A name containing any digit is refused on both the client and the server.

**Phone.** The value is trimmed and checked against
`/^[\d\s\-\+\(\)]+$/` before it reaches `packages.phone`. An empty phone is
allowed; letters and other symbols are refused with a field-level error. The
same rule is applied in `validatePackageFields`, so a hand-written request cannot
skip the form.

**Destination.** The server builds the display value from the six parts and keeps
both representations:

```js
const destination = destCountry
  ? `${destCountry}${destRegion ? `, ${destRegion}` : ""}${destCity ? `, ${destCity}` : ""}` +
    `${destStreet1 ? `, ${destStreet1}` : ""}${destStreet2 ? `, ${destStreet2}` : ""}` +
    `${destZip ? ` ${destZip}` : ""}`.trim()
  : String(body.destination ?? "").trim();
```

If only the old `destination` string is supplied, it is accepted unchanged, which
keeps older clients and existing rows working. If any structured part is supplied,
a country is required. `updatePackage`, `rekeyPackage`, `SELECT_PACKAGE` and
`hydrate` all carry the new columns; the editor pre-fills them and falls back to
the saved one-line destination when an older parcel has no parts.

The changed-field audit now names `phone` and each destination part, alongside
the original fields.

---

## 4. Verification

The checks below were direct HTTP requests against an isolated instance using
`MERIDIAN_DB=/tmp/meridian-bugs.db` on port 3999, plus source and parser checks.
The new form fields and API behaviour are also covered by
`playwright-test/test-meridian.spec.js` (five tests, all passing against the
running server on port 3000).

| Check | Result |
| --- | --- |
| First sign-in | 200 |
| Second sign-in for the same account | 200 |
| First cookie after the second sign-in | 401 |
| Second cookie | 200 |
| Suspend the signed-in administrator | 409 with the guard message |
| Create an account with a chosen password | 201, no generated password returned |
| Sign in with that chosen password | 200 |
| Password shorter than 8 characters | 400 |
| Remove a parcel’s only checkpoint | 409 |
| Register a parcel with `["Fragile","Cold","Dangerous Goods"]` | 201, stored as `Fragile, Cold, Dangerous Goods` |
| Register with an unknown handling tag | 400 |
| Register a lower-case duplicate tracking ID | refused |
| Five wrong passwords, then the correct one | 401 ×5, then 429 |
| Consignee containing a digit | 400 |
| Consignee with accents (`José Ñuñez`) | 201 |
| Register with given / middle / surname | 201, stored as `Chun Wai Lam` |
| Register with structured destination | 201, six columns populated and the consolidated string built |
| Register with a legacy destination only | 201, `destination` preserved |
| Phone containing letters | 400 |
| Phone containing digits and `+ - ( )` | 201 |
| Database upgraded from version 2 | version 3, six destination columns and `phone` added |
| Playwright suite (`playwright-test/test-meridian.spec.js`) | 7/7 passed, including keyboard and camera scan-to-receive flows |
| Audit rows carry numeric IDs | yes |
| `/`, `/index.html`, `/console.html` | 200 |
| `node --check` on server files | pass |
| Inline scripts in both pages | parse pass |

The browser check covered the sign-in page and both new form paths: the admin
parcel editor and the warehouse inbound form were exercised against the running
server. The editor pre-filled an existing record, a saved edit round-tripped
through SQLite, and an inbound registration produced the expected consolidated
consignee and destination. The scan flow was then walked through the same page
with a fresh order: scanning its Code 128 label set it to `received`, appended
`Package received at the dock`, and the customer's Notifications screen showed
that checkpoint. A second scan added nothing. The camera path was checked with
a canvas stream carrying the label's real bar rectangles: the viewfinder opened,
Close camera released it and restored focus, and showing the label received a
fresh parcel. No console errors were reported.

The camera only works on a secure address (`http://127.0.0.1:3000` or HTTPS).
The plain-HTTP LAN address from `share.bat` cannot grant `getUserMedia`; the
panel explains that and the keyboard/manual path still works. The single-file
shell now declares `allow="camera"` on its iframe, without which the built app
failed even though `/console.html` worked.

### Screenshots

![Blank sign-in form with no prefilled email](bugfix-signin-blank.png)

![Password error shown inline, with no duplicate line below the button](bugfix-signin-error-mobile.png)

![Warehouse Inbound screen after scanning: status received and a new checkpoint](scan-received-dock.png)

![Camera viewfinder open over the Scan to receive panel](scan-camera-modal.png)

![Customer Notifications screen showing the received-package notice](scan-notified-customer.png)

---

## 5. Known limitations

- **The throttle is in memory.** A restart clears it. It also means a known email
  address can be deliberately locked out for 15 minutes from one address.
- **The phone belongs to the parcel.** It is the consignee's contact number for
  that delivery, stored in `packages.phone`, not a phone number on the user
  account. A customer with several parcels can therefore have a different number
  on each one.
- **Old destinations are not parsed into parts.** A parcel registered before the
  split keeps its one-line `destination`; the editor shows that saved line and
  leaves the six structured fields empty until an administrator fills them in.
- **The shared database means one session per account across every port.** A
  sign-in on the review instance signs that account out on the original server.
- **Line references** in this document are to the files as changed; any later
  edit may move them.

---

## 6. Remaining PDF suggestions

One optional item is deliberately left for separate work:

1. **Two-factor authentication for administrators.** Needs TOTP enrolment, a QR
   code, recovery codes and a verification step in sign-in. It was marked
   optional and is intentionally out of scope for this build.

The consignee split, contact phone and detailed destination are now implemented;
see section 3.9.

---

## 7. How to review

- Updated app: `http://127.0.0.1:3000` (the server started for review serves the
  rebuilt single-file bundle).
- Run the automated checks with the server up:

```bash
npx playwright test playwright-test/test-meridian.spec.js --reporter=line --workers=1
```

- Rebuild the single-file bundle after any further page edit:

```bash
node build-single.mjs
```
