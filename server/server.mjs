/* Meridian Freight - HTTP server: static files plus the JSON API the console
   now talks to.

   Zero dependencies on purpose. The rest of this project is plain HTML, CSS and
   JavaScript with no build step, so the server uses node:http, node:sqlite and
   node:crypto and nothing else. `node server/server.mjs` is the whole install.

   Two rules shape the API:

   1. The client is untrusted. Every request re-reads the caller's role from the
      users table rather than trusting the session record, so deactivating or
      demoting an account takes effect on the next request instead of when the
      session happens to expire.
   2. Deny by default. A route that does not name the roles it accepts rejects
      everyone. */

import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";

import { hashPassword, verifyPassword, newToken, tokenFingerprint } from "./auth.mjs";
import {
  openDatabase, seedIfEmpty, stateFor, findPackage, userByEmail, userById, users,
  appendHistory, logAudit, touchUser, nextTrackingId, DB_PATH,
  updatePackage, deletePackage, rekeyPackage, setPackageStatus, deleteHistoryEntry,
} from "./db.mjs";

/* PORT is honoured when it is a real number, including 0 for "any free port".
   An empty or unparsable value falls back to 3000 rather than being coerced to
   0 by Number(""), which would silently move the app to a random port. */
function resolvePort(raw) {
  if (raw === undefined || raw === null || String(raw).trim() === "") return 3000;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 65535 ? n : 3000;
}
const PORT = resolvePort(process.env.PORT);
const HOST = process.env.HOST ?? "127.0.0.1";
const SESSION_COOKIE = "mf-session";
const SESSION_HOURS = 12;
const MAX_BODY = 64 * 1024;
/* The floor a password typed by an administrator has to clear. It sits below
   the ten characters of the seeded demo passwords and above the twelve of the
   one-time values this server generates, so nothing already stored is
   invalidated by it. */
const MIN_PASSWORD = 8;

/* Sign-in throttling. scrypt makes one guess expensive, but not expensive
   enough to stop a loop left running overnight, so failures for the same
   email from the same address are counted and refused for a while. Kept in
   memory on purpose: this is a brake, not an audit record, and a restart
   clearing it is acceptable. */
const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const LOGIN_MAX_FAILURES = 5;
const loginFailures = new Map();

function loginKey(req, email) {
  const ip = req.socket?.remoteAddress ?? "unknown";
  return `${ip}|${email}`;
}

/* Returns 0 when the caller may try, or the whole minutes left to wait. */
function loginBlockedFor(key) {
  const entry = loginFailures.get(key);
  if (!entry) return 0;
  const elapsed = Date.now() - entry.first;
  if (elapsed > LOGIN_WINDOW_MS) {
    loginFailures.delete(key);
    return 0;
  }
  if (entry.count < LOGIN_MAX_FAILURES) return 0;
  return Math.max(1, Math.ceil((LOGIN_WINDOW_MS - elapsed) / 60000));
}

function noteLoginFailure(key) {
  const now = Date.now();
  const entry = loginFailures.get(key);
  if (!entry || now - entry.first > LOGIN_WINDOW_MS) loginFailures.set(key, { count: 1, first: now });
  else entry.count += 1;
}

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const TRACKING_ID = /^MF[0-9]{6,12}$/;
const STATUS_RECEIVED = "received";
const IN_STOCK = ["received", "stored"];
/* The checkpoint a barcode scan writes. It is deliberately different from the
   label the manual inbound form writes, so the customer's notification says
   the parcel was scanned in at the dock rather than repeating the registration
   line. */
const SCAN_RECEIVED_LABEL = "Package received at the dock";

/* Handling is a set of tags, not one value: a parcel can be Cold and Fragile at
   once. It is stored as a comma-separated list, which keeps the column a STRICT
   TEXT and leaves every existing single value ("Cold") readable. */
const HANDLING_TAGS = ["Standard", "Fragile", "Cold", "Dangerous Goods", "Keep Upright"];

const db = openDatabase();
const seeded = await seedIfEmpty(db);
if (seeded) console.log("Seeded the database with the demo records.");

/* ---------------------------------------------------------------------------
   Static files

   An explicit allowlist rather than a directory walk: with four fixed names
   there is no path for a traversal attempt to travel down. The single-file
   build is the default document when it has been generated; otherwise the
   source sign-in page is served so the server is useful before a build.
--------------------------------------------------------------------------- */

const HTML = "text/html; charset=utf-8";

function staticRoutes() {
  const built = existsSync(join(ROOT, "public", "meridian.html"));
  return new Map([
    ["/",              built ? ["public", "meridian.html"] : ["site", "index.html"]],
    ["/meridian.html", built ? ["public", "meridian.html"] : ["site", "index.html"]],
    ["/index.html",    ["site", "index.html"]],
    ["/console.html",  ["site", "console.html"]],
    ["/network.html",  ["site", "network.html"]],
  ]);
}

async function serveStatic(req, res, pathname) {
  const entry = staticRoutes().get(pathname);
  if (!entry) {
    send(res, 404, "text/plain; charset=utf-8", "Not found\n");
    return true;
  }
  const file = join(ROOT, entry[0], entry[1]);
  try {
    const info = await stat(file);
    send(res, 200, HTML, await readFile(file), {
      "Cache-Control": "no-store",
      "Content-Length": String(info.size),
    });
  } catch {
    send(res, 500, "text/plain; charset=utf-8", "Static file missing\n");
  }
  return true;
}

/* ---------------------------------------------------------------------------
   Plumbing
--------------------------------------------------------------------------- */

function send(res, status, type, body, extraHeaders = {}) {
  const payload = Buffer.isBuffer(body) ? body : Buffer.from(String(body));
  res.writeHead(status, {
    "Content-Type": type,
    "Content-Length": String(payload.length),
    "X-Content-Type-Options": "nosniff",
    ...extraHeaders,
  });
  res.end(payload);
}

function sendJson(res, status, value, extraHeaders = {}) {
  send(res, status, "application/json; charset=utf-8", JSON.stringify(value), extraHeaders);
}

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of String(header).split(";")) {
    const eq = part.indexOf("=");
    if (eq < 0) continue;
    out[part.slice(0, eq).trim()] = decodeURIComponent(part.slice(eq + 1).trim());
  }
  return out;
}

/* Secure is added only when the request actually arrived over TLS. Adding it
   unconditionally would make the cookie vanish on http://localhost during
   development, and a cookie that silently does not stick is worse than one
   without the flag on a loopback origin. Once this sits behind HTTPS the flag
   appears by itself. */
function sessionCookie(token, maxAgeSeconds, secure) {
  const parts = [
    `${SESSION_COOKIE}=${encodeURIComponent(token)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
  ];
  if (maxAgeSeconds > 0) parts.push(`Max-Age=${maxAgeSeconds}`);
  else parts.push("Max-Age=0");
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

function isSecureRequest(req) {
  return (req.headers["x-forwarded-proto"] ?? "").split(",")[0].trim() === "https";
}

async function readJson(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY) throw Object.assign(new Error("Body too large"), { status: 413 });
    chunks.push(chunk);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw Object.assign(new Error("Invalid JSON"), { status: 400 });
  }
}

/* Same-origin check for state-changing requests. SameSite=Lax already stops a
   cross-site POST from carrying the cookie; this is the second lock, and it is
   what catches a request that arrives with a cookie but a foreign Origin. */
function originAllowed(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // same-origin fetch from some clients omits it
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/* ---------------------------------------------------------------------------
   Sessions and authorisation
--------------------------------------------------------------------------- */

function pruneSessions() {
  db.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(new Date().toISOString());
  const cutoff = Date.now() - LOGIN_WINDOW_MS;
  for (const [key, entry] of loginFailures) {
    if (entry.first < cutoff) loginFailures.delete(key);
  }
}

/* Resolves the caller, or null. The role is read from `users`, never from the
   session row, so a role change is not something a stale session can hold on
   to. A deactivated account loses access immediately and its session is
   dropped. */
function authenticate(req) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (!token) return null;

  const row = db.prepare(
    "SELECT * FROM sessions WHERE token_hash = ? AND expires_at > ?"
  ).get(tokenFingerprint(token), new Date().toISOString());
  if (!row) return null;

  const user = userById(db, row.user_id);
  if (!user) {
    db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(row.token_hash);
    return null;
  }
  if (user.active !== 1) {
    /* Deactivated accounts cannot keep a live session. */
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
    return null;
  }
  return { user, tokenHash: row.token_hash };
}

function deny(res, status, message) {
  sendJson(res, status, { error: message });
}

/* ---------------------------------------------------------------------------
   Route handlers
--------------------------------------------------------------------------- */

async function signIn(req, res) {
  const body = await readJson(req);
  const email = String(body.email ?? "").trim().toLowerCase();
  const password = String(body.password ?? "");

  if (!EMAIL.test(email) || password.length === 0) {
    deny(res, 400, "Enter an email address and a password.");
    return;
  }

  /* The brake goes before the hash, so a blocked caller costs nothing. The
     message names no account, so it cannot be used to learn who exists. */
  const attemptKey = loginKey(req, email);
  const waitMinutes = loginBlockedFor(attemptKey);
  if (waitMinutes > 0) {
    deny(res, 429, `Too many sign-in attempts. Try again in ${waitMinutes} minute${waitMinutes === 1 ? "" : "s"}.`);
    return;
  }

  const user = userByEmail(db, email);
  /* One message and one code path for "no such account" and "wrong password",
     so the response cannot be used to enumerate who holds an account. The
     hashing runs either way for the same reason. */
  const ok = user
    ? await verifyPassword(password, user.password_hash)
    : await verifyPassword(password, await hashPassword("no-such-account"));

  if (!user || !ok) {
    noteLoginFailure(attemptKey);
    deny(res, 401, "Those details do not match an account.");
    return;
  }
  if (user.active !== 1) {
    deny(res, 403, "That account is suspended. Ask an administrator to restore it.");
    return;
  }

  /* One session per account. Signing in here ends the same account's sessions
     on every other device, so a shared password cannot be used by two people
     at once and a forgotten tab elsewhere is signed out. */
  loginFailures.delete(attemptKey);
  pruneSessions();
  const token = newToken();
  const now = new Date();
  const expires = new Date(now.getTime() + SESSION_HOURS * 3600000);
  db.prepare("DELETE FROM sessions WHERE user_id = ?").run(user.id);
  db.prepare(
    "INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)"
  ).run(tokenFingerprint(token), user.id, now.toISOString(), expires.toISOString());
  touchUser(db, user.id);

  sendJson(res, 200, {
    user: { name: user.name, email: user.email, role: user.role },
    state: stateFor(db, user),
    expiresAt: expires.toISOString(),
  }, { "Set-Cookie": sessionCookie(token, SESSION_HOURS * 3600, isSecureRequest(req)) });
}

async function signOut(req, res) {
  const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
  if (token) db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenFingerprint(token));
  send(res, 204, "application/json; charset=utf-8", "", {
    "Set-Cookie": sessionCookie("", 0, isSecureRequest(req)),
  });
}

function currentSession(req, res, auth) {
  sendJson(res, 200, {
    user: { name: auth.user.name, email: auth.user.email, role: auth.user.role },
    state: stateFor(db, auth.user),
  });
}

/* Accepts a tag, an array of tags, or the stored comma-separated string, and
   returns the canonical list or null when something is not a known tag. The
   composite "Standard" is dropped as soon as a real tag is present, so the
   record never claims both. */
function normaliseHandling(raw) {
  const list = Array.isArray(raw) ? raw : String(raw ?? "").split(",");
  const picked = [];
  for (const item of list) {
    const text = String(item).trim();
    if (!text) continue;
    const match = HANDLING_TAGS.find((tag) => tag.toLowerCase() === text.toLowerCase());
    if (!match) return null;
    if (!picked.includes(match)) picked.push(match);
  }
  const real = picked.filter((tag) => tag !== "Standard");
  return real.length ? real.join(", ") : "Standard";
}

/* The field rules, in one place. Registration and the administrator's edit route
   both call this, so the two cannot drift into accepting different values for the
   same column - which is exactly how a "validated" field ends up unvalidated on
   the second path that writes it. */
function parseConsignee(name) {
  /* Whitespace split rather than an ASCII-letter pattern: names with accents,
     apostrophes or hyphens should still reach the three fields intact. The
     consolidated string is what is stored; this split is for the editor. */
  const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return { given: "", middle: undefined, surname: "" };
  if (parts.length === 1) return { given: parts[0], middle: undefined, surname: "" };
  if (parts.length === 2) return { given: parts[0], middle: undefined, surname: parts[1] };
  return {
    given: parts[0],
    middle: parts.slice(1, -1).join(" "),
    surname: parts.at(-1),
  };
}

function consigneeToString(parsed) {
  if (parsed.surname) return `${parsed.given} ${parsed.middle || ""} ${parsed.surname}`.replace(/\s+/g, " ").trim();
  if (parsed.middle) return `${parsed.given} ${parsed.middle}`.replace(/\s+/g, " ").trim();
  return parsed.given;
}

function validatePackageFields(body) {
  /* The form now posts given / middle / surname, but older clients post one
     `consignee` string. Accept both and normalise to the single stored value. */
  const given = String(body.consigneeGiven ?? "").trim();
  const middle = String(body.consigneeMiddle ?? "").trim();
  const surname = String(body.consigneeSurname ?? "").trim();
  let consignee = String(body.consignee ?? "").trim();
  if (!consignee && (given || middle || surname)) {
    consignee = [given, middle, surname].filter(Boolean).join(" ");
  }
  if (!consignee) return { error: "A consignee name is required." };
  if (consignee.length > 80) return { error: "A consignee name cannot exceed 80 characters." };
  if (/[0-9]/.test(consignee)) return { error: "A consignee name cannot contain digits." };

  const email = String(body.email ?? "").trim().toLowerCase();
  if (!EMAIL.test(email)) return { error: "A valid customer email is required." };

  // --- Structured destination (new), with the old single string as fallback ---
  const destCountry = String(body.destinationCountry ?? "").trim();
  const destRegion = String(body.destinationRegion ?? "").trim();
  const destCity = String(body.destinationCity ?? "").trim();
  const destStreet1 = String(body.destinationStreet1 ?? "").trim();
  const destStreet2 = String(body.destinationStreet2 ?? "").trim();
  const destZip = String(body.destinationZip ?? "").trim();

  const hasStructured = [destRegion, destCity, destStreet1, destStreet2, destZip].some(Boolean);
  if (hasStructured && !destCountry) {
    return { error: "A destination country is required when the destination is split into parts." };
  }

  const structuredDestination = destCountry ? `${destCountry}${destRegion ? `, ${destRegion}` : ""}${
    destCity ? `, ${destCity}` : ""
  }${destStreet1 ? `, ${destStreet1}` : ""}${destStreet2 ? `, ${destStreet2}` : ""}${
    destZip ? ` ${destZip}` : ""
  }`.trim() : "";
  const destination = structuredDestination || String(body.destination ?? "").trim();
  if (!destination) return { error: "A destination is required." };

  const pieces = Number(body.pieces);
  if (!Number.isInteger(pieces) || pieces < 1 || pieces > 999) {
    return { error: "Pieces must be a whole number from 1 to 999." };
  }
  const weight = Number(body.weight);
  if (!Number.isFinite(weight) || weight <= 0 || weight > 2000) {
    return { error: "Weight must be between 0.1 and 2000 kg." };
  }
  const handling = normaliseHandling(body.handling);
  if (handling === null) {
    return { error: `Handling must be one of ${HANDLING_TAGS.join(", ")}, alone or in combination.` };
  }

  // --- Phone number (new) ---
  const phone = String(body.phone ?? "").trim();
  if (phone && !/^[\d\s\-\+\(\)]+$/.test(phone)) {
    return { error: "Phone number must contain only digits and symbols + - ( )" };
  }

  const parsedConsignee = parseConsignee(consignee);
  const consigneeStr = consigneeToString(parsedConsignee);

  return {
    value: {
      consignee: consigneeStr,
      email,
      destination,
      destinationCountry: destCountry,
      destinationRegion: destRegion,
      destinationCity: destCity,
      destinationStreet1: destStreet1,
      destinationStreet2: destStreet2,
      destinationZip: destZip,
      phone,
      pieces,
      weight: Math.round(weight * 10) / 10,
      handling,
    },
  };
}

/* Registration rules, mirroring what the form already enforces client-side so
   a hand-rolled request cannot skip them. */
function validateNewPackage(body) {
  const id = String(body.id ?? "").trim().toUpperCase();
  if (!TRACKING_ID.test(id)) {
    return { error: "Tracking IDs are MF followed by 6 to 12 digits." };
  }
  if (findPackage(db, id)) {
    return { error: `${id} is already registered. Inventory records must be unique.` };
  }

  const fields = validatePackageFields(body);
  if (fields.error) return fields;
  return { value: { id, ...fields.value } };
}

async function registerPackage(req, res, auth) {
  const parsed = validateNewPackage(await readJson(req));
  if (parsed.error) {
    deny(res, 400, parsed.error);
    return;
  }
  const p = parsed.value;

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO packages (id, consignee, email, destination, destination_country, destination_region,
         destination_city, destination_street1, destination_street2, destination_zip, phone,
         pieces, weight, handling, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(p.id, p.consignee, p.email, p.destination, p.destinationCountry, p.destinationRegion,
          p.destinationCity, p.destinationStreet1, p.destinationStreet2, p.destinationZip,
          p.phone, p.pieces, p.weight, p.handling, STATUS_RECEIVED, new Date().toISOString());
    appendHistory(db, p.id, "Received at Kwai Chung T4", "Kwai Chung T4");
    logAudit(db, auth.user.name, "Registered inbound package", p.id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 201, { state: stateFor(db, auth.user) });
}

/* Scan-to-receive. The barcode carries the tracking ID, so the scanner is just
   a fast way to name the parcel. A parcel that is still at the terminal or in
   stock can be received; one already loaded, departed, out or delivered cannot
   be pulled back to inbound. The last checkpoint makes a double scan idempotent:
   a second read of the same label does not add a second customer notification. */
async function receivePackage(req, res, auth, id) {
  const pkg = findPackage(db, id);
  if (!pkg) return deny(res, 404, `${id} is not registered.`);
  if (!IN_STOCK.includes(pkg.status)) {
    return deny(res, 409, `${id} is ${pkg.status}; it has already left inbound.`);
  }

  const last = pkg.history[pkg.history.length - 1];
  if (last && last.label === SCAN_RECEIVED_LABEL) {
    return sendJson(res, 200, { state: stateFor(db, auth.user), already: true });
  }

  const at = new Date().toISOString();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE packages SET status = 'received' WHERE id = ?").run(id);
    appendHistory(db, id, SCAN_RECEIVED_LABEL, "Kwai Chung T4", at);
    logAudit(db, auth.user.name, "Received parcel by barcode scan", id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user), already: false, at });
}

async function loadPackage(req, res, auth, id) {
  const pkg = findPackage(db, id);
  if (!pkg) return deny(res, 404, `${id} is not registered.`);
  if (!IN_STOCK.includes(pkg.status)) {
    return deny(res, 409, `${id} is ${pkg.status}; only stock can be loaded onto a run.`);
  }
  const run = nextRunLabel();
  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE packages SET status = 'loaded' WHERE id = ?").run(id);
    appendHistory(db, id, `Loaded onto run ${run}`, "Kwai Chung T4");
    logAudit(db, auth.user.name, `Loaded parcel to run ${run}`, id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user), run });
}

async function departPackage(req, res, auth, id) {
  const pkg = findPackage(db, id);
  if (!pkg) return deny(res, 404, `${id} is not registered.`);
  if (pkg.status !== "loaded") {
    return deny(res, 409, `${id} is ${pkg.status}; only a loaded parcel can depart.`);
  }
  const hubs = ["Tuen Mun sort hub", "Kowloon Bay depot", "Airport cargo terminal"];
  const run = nextRunLabel();
  const at = new Date().toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE packages SET status = 'departed' WHERE id = ?").run(id);
    appendHistory(db, id, `Left the terminal on run ${run}`, "Kwai Chung T4", at);
    appendHistory(db, id, `Sorted at ${hubs[Math.floor(Math.random() * hubs.length)]}`, "In transit", at);
    logAudit(db, auth.user.name, `Departed run ${run}`, id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user), run });
}

/* The console's two bulk actions name one run together, so they are one write
   on the server as well: a single run label and one audit line per action,
   exactly as the single-package path produces. */
/* ---------------------------------------------------------------------------
   Administrator edits to a parcel

   The dock moves parcels along the workflow; these routes correct the record
   itself. Each is admin-only, re-validates on the server, writes an audit line,
   and returns the authoritative state so the client adopts it wholesale.
--------------------------------------------------------------------------- */

const PACKAGE_STATUSES = ["received", "stored", "loaded", "departed", "out", "delivered"];

async function editPackage(req, res, auth, id) {
  const pkg = findPackage(db, id);
  if (!pkg) return deny(res, 404, `${id} is not registered.`);

  const parsed = validatePackageFields(await readJson(req));
  if (parsed.error) return deny(res, 400, parsed.error);
  const next = parsed.value;

  /* Only the fields that actually moved are named, so the trail says what was
     corrected rather than that "something" was. */
  const changed = ["consignee", "email", "phone",
    "destinationCountry", "destinationRegion", "destinationCity",
    "destinationStreet1", "destinationStreet2", "destinationZip",
    "destination", "pieces", "weight", "handling"]
    .filter((key) => pkg[key] !== next[key]);

  if (changed.length === 0) {
    return sendJson(res, 200, { state: stateFor(db, auth.user), changed: [] });
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    updatePackage(db, id, next);
    logAudit(db, auth.user.name, `Edited parcel (${changed.join(", ")})`, id);
    /* A changed email moves the parcel into another customer's view, because the
       customer's state is scoped by email. That is an ownership change rather
       than a field edit, so it earns its own line. */
    if (pkg.email !== next.email) {
      logAudit(db, auth.user.name, `Reassigned parcel from ${pkg.email} to ${next.email}`, id);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user), changed });
}

async function removeParcel(req, res, auth, id) {
  const pkg = findPackage(db, id);
  if (!pkg) return deny(res, 404, `${id} is not registered.`);

  let removed;
  db.exec("BEGIN IMMEDIATE");
  try {
    removed = deletePackage(db, id);
    logAudit(db, auth.user.name,
      `Deleted parcel (${removed.history} checkpoint${removed.history === 1 ? "" : "s"} removed)`, id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user), removed: { id, history: removed.history } });
}

async function rekeyParcel(req, res, auth, id) {
  const pkg = findPackage(db, id);
  if (!pkg) return deny(res, 404, `${id} is not registered.`);

  const body = await readJson(req);
  const to = String(body.id ?? "").trim().toUpperCase();
  if (!TRACKING_ID.test(to)) {
    return deny(res, 400, "Tracking IDs are MF followed by 6 to 12 digits.");
  }
  if (to === id) return deny(res, 409, "That is the tracking ID it already has.");
  if (findPackage(db, to)) {
    return deny(res, 409, `${to} is already registered. Inventory records must be unique.`);
  }

  let moved;
  db.exec("BEGIN IMMEDIATE");
  try {
    moved = rekeyPackage(db, id, to);
    /* Printed labels carry the old ID. Nothing can recall a sticker already on a
       box, so the audit line is the only record that the two refer to one parcel. */
    logAudit(db, auth.user.name, `Changed tracking ID from ${id} to ${to}`, to);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user), from: id, to, history: moved.history });
}

async function correctStatus(req, res, auth, id) {
  const pkg = findPackage(db, id);
  if (!pkg) return deny(res, 404, `${id} is not registered.`);

  const body = await readJson(req);
  const status = String(body.status ?? "").trim().toLowerCase();
  if (!PACKAGE_STATUSES.includes(status)) {
    return deny(res, 400, `Status must be one of ${PACKAGE_STATUSES.join(", ")}.`);
  }
  if (pkg.status === status) {
    return sendJson(res, 200, { state: stateFor(db, auth.user), changed: false });
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    setPackageStatus(db, id, status);
    /* Set on its own, the status would contradict the checkpoints, which is the
       one thing a tracking screen must never do. So the correction is written
       into the history it disagrees with. */
    appendHistory(db, id, `Status corrected to ${status}`, "Manual correction");
    logAudit(db, auth.user.name, `Corrected status (${pkg.status} to ${status})`, id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user), changed: true });
}

async function addCheckpoint(req, res, auth, id) {
  const pkg = findPackage(db, id);
  if (!pkg) return deny(res, 404, `${id} is not registered.`);

  const body = await readJson(req);
  const label = String(body.label ?? "").trim();
  if (!label) return deny(res, 400, "A checkpoint needs a description.");
  if (label.length > 120) return deny(res, 400, "A checkpoint description cannot exceed 120 characters.");
  const place = String(body.place ?? "").trim() || "Manual entry";
  if (place.length > 60) return deny(res, 400, "A checkpoint location cannot exceed 60 characters.");

  db.exec("BEGIN IMMEDIATE");
  try {
    appendHistory(db, id, label, place);
    logAudit(db, auth.user.name, `Added checkpoint "${label}"`, id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 201, { state: stateFor(db, auth.user) });
}

async function removeCheckpoint(req, res, auth, id, rawSeq) {
  const pkg = findPackage(db, id);
  if (!pkg) return deny(res, 404, `${id} is not registered.`);

  const seq = Number(rawSeq);
  if (!Number.isInteger(seq) || seq < 0) return deny(res, 404, "That checkpoint does not exist.");

  /* A parcel with no checkpoints cannot be drawn: the customer card, the recent
     inbound table and the departed list all read the first or last one. Rather
     than let an administrator delete the record into a state the interface
     cannot render, the last checkpoint stays until a replacement is added. */
  const { n: checkpoints } = db.prepare(
    "SELECT COUNT(*) AS n FROM package_history WHERE package_id = ?"
  ).get(id);
  if (checkpoints <= 1) {
    return deny(res, 409, "A parcel must keep at least one checkpoint. Add the replacement first, then remove this one.");
  }

  let removed;
  db.exec("BEGIN IMMEDIATE");
  try {
    removed = deleteHistoryEntry(db, id, seq);
    if (!removed) {
      db.exec("ROLLBACK");
      return deny(res, 404, "That checkpoint does not exist.");
    }
    /* The trail loses an entry, so the record of what was lost has to live
       somewhere: the removed text goes into the audit line verbatim. */
    logAudit(db, auth.user.name, `Removed checkpoint "${removed.label}" at ${removed.at}`, id);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user), removed });
}

async function loadAllInStock(req, res, auth) {
  const rows = db.prepare(
    "SELECT id FROM packages WHERE status IN ('received','stored') ORDER BY id"
  ).all();
  if (rows.length === 0) return deny(res, 409, "Nothing is in stock to load.");

  const run = nextRunLabel();
  db.exec("BEGIN IMMEDIATE");
  try {
    const setStatus = db.prepare("UPDATE packages SET status = 'loaded' WHERE id = ?");
    for (const { id } of rows) {
      setStatus.run(id);
      appendHistory(db, id, `Loaded onto run ${run}`, "Kwai Chung T4");
    }
    logAudit(db, auth.user.name, `Loaded parcels to run ${run}`, `${rows.length} parcels`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user), run, count: rows.length });
}

async function departAllLoaded(req, res, auth) {
  const rows = db.prepare("SELECT id FROM packages WHERE status = 'loaded' ORDER BY id").all();
  if (rows.length === 0) return deny(res, 409, "No loaded parcels are waiting to depart.");

  const hubs = ["Tuen Mun sort hub", "Kowloon Bay depot", "Airport cargo terminal"];
  const run = nextRunLabel();
  const at = new Date().toISOString();

  db.exec("BEGIN IMMEDIATE");
  try {
    const setStatus = db.prepare("UPDATE packages SET status = 'departed' WHERE id = ?");
    for (const { id } of rows) {
      setStatus.run(id);
      appendHistory(db, id, `Left the terminal on run ${run}`, "Kwai Chung T4", at);
      appendHistory(db, id, `Sorted at ${hubs[Math.floor(Math.random() * hubs.length)]}`, "In transit", at);
    }
    logAudit(db, auth.user.name, `Departed run ${run}`, `${rows.length} parcels`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user), run, count: rows.length });
}

function nextRunLabel() {
  const d = new Date();
  const hour = String(d.getHours()).padStart(2, "0");
  return `${hour}:${d.getMinutes() < 30 ? "00" : "30"}`;
}

async function createUser(req, res, auth) {
  const body = await readJson(req);
  const name = String(body.name ?? "").trim();
  const email = String(body.email ?? "").trim().toLowerCase();
  const role = String(body.role ?? "customer");

  if (!name) return deny(res, 400, "A name is required.");
  if (!EMAIL.test(email)) return deny(res, 400, "A valid email address is required.");
  if (!["customer", "warehouse", "admin"].includes(role)) return deny(res, 400, "Unknown role.");
  if (userByEmail(db, email)) return deny(res, 409, `${email} already holds an account.`);

  /* A new account gets a one-time password rather than a blank hash. There is
     no mail delivery in this project, so the caller is told the value once and
     is expected to change it. */
  /* An administrator may choose the password, which is the point: a new
     account no longer has to start with a value nobody can remember. An empty
     field still falls back to the one-time value, because there is no mail
     delivery in this project. */
  const supplied = typeof body.password === "string" && body.password.length > 0 ? body.password : null;
  if (supplied !== null && supplied.length < MIN_PASSWORD) {
    return deny(res, 400, `A password needs at least ${MIN_PASSWORD} characters.`);
  }

  const temporary = supplied ?? newToken().slice(0, 12);
  const hash = await hashPassword(temporary);

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare(
      `INSERT INTO users (id, name, email, role, active, last_active, password_hash)
       VALUES (?, ?, ?, ?, 1, ?, ?)`
    ).run(`u-${Date.now()}`, name, email, role, new Date().toISOString(), hash);
    logAudit(db, auth.user.name, "Created account", email);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 201, {
    state: stateFor(db, auth.user),
    temporaryPassword: supplied === null ? temporary : null,
  });
}

async function toggleUser(req, res, auth, id) {
  const target = userById(db, id);
  if (!target) return deny(res, 404, "No such account.");

  /* Suspending yourself would end the session making the request and could
     leave nobody able to restore the account. Refused like deleting yourself
     already is. */
  if (id === auth.user.id) {
    return deny(res, 409, "That is the account you are signed in with. You cannot suspend your own account.");
  }

  const active = target.active === 1 ? 0 : 1;

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE users SET active = ? WHERE id = ?").run(active, id);
    if (active === 0) db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
    logAudit(db, auth.user.name, active ? "Restored account" : "Suspended account", target.email);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user) });
}

async function changeUserRole(req, res, auth, id) {
  const target = userById(db, id);
  if (!target) return deny(res, 404, "No such account.");
  const body = await readJson(req);
  const role = String(body.role ?? "");
  if (!["customer", "warehouse", "admin"].includes(role)) return deny(res, 400, "Unknown role.");

  /* Refuse to remove the last active administrator: doing so would leave the
     system with nobody able to grant the role back. */
  if (target.role === "admin" && role !== "admin") {
    const { n } = db.prepare(
      "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?"
    ).get(id);
    if (n === 0) return deny(res, 409, "This is the last active administrator; the role cannot be changed.");
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE users SET role = ? WHERE id = ?").run(role, id);
    /* Sessions carry no role, but a role change is a privilege change, so
       outstanding sessions are dropped and the holder signs in again. */
    db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
    logAudit(db, auth.user.name, "Changed role", `${target.email} to ${role}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user) });
}

/* Two account powers the Users screen did not have: setting a password and
   removing an account outright. Both are administrator actions, both are
   audited, and both are refused when they would lock the system out of itself. */

async function setUserPassword(req, res, auth, id) {
  const target = userById(db, id);
  if (!target) return deny(res, 404, "No such account.");

  const body = await readJson(req);
  const supplied = typeof body.password === "string" ? body.password : null;
  if (supplied !== null && supplied.length < MIN_PASSWORD) {
    return deny(res, 400, `A password needs at least ${MIN_PASSWORD} characters.`);
  }

  /* With no password in the request this issues a one-time value and hands it
     back once, which is the contract creating an account already uses: there is
     no mail delivery in this project, so the administrator passes it on. */
  const temporary = supplied ?? newToken().slice(0, 12);
  const hash = await hashPassword(temporary);

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE users SET password_hash = ? WHERE id = ?").run(hash, id);

    /* A password is a credential, so every session it could have authorised is
       dropped. The one exception is the caller's own session, and only when
       they are resetting their own password: signing the administrator out
       with their own click would make the button unusable. */
    if (id === auth.user.id) {
      db.prepare("DELETE FROM sessions WHERE user_id = ? AND token_hash <> ?").run(id, auth.tokenHash);
    } else {
      db.prepare("DELETE FROM sessions WHERE user_id = ?").run(id);
    }
    logAudit(db, auth.user.name, supplied === null ? "Issued a new password" : "Changed password", target.email);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  sendJson(res, 200, {
    state: stateFor(db, auth.user),
    temporaryPassword: supplied === null ? temporary : null,
  });
}

function deleteUser(req, res, auth, id) {
  const target = userById(db, id);
  if (!target) return deny(res, 404, "No such account.");

  /* Both guards are about not locking the system out of itself: an account
     cannot be deleted with the session that is deleting it, and the last active
     administrator cannot be deleted at all. */
  if (id === auth.user.id) {
    return deny(res, 409, "That is the account you are signed in with. Sign in as another administrator to delete it.");
  }
  if (target.role === "admin") {
    const { n } = db.prepare(
      "SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id <> ?"
    ).get(id);
    if (n === 0) return deny(res, 409, "This is the last active administrator; the account cannot be deleted.");
  }

  /* Parcels are keyed by the customer's email address rather than by the
     account, so deleting an account leaves the freight records where they are.
     The count goes into the audit line because "the account is gone but the
     parcels are not" is the part that would otherwise surprise someone. */
  const { parcels } = db.prepare("SELECT COUNT(*) AS parcels FROM packages WHERE email = ?").get(target.email);

  db.exec("BEGIN IMMEDIATE");
  try {
    /* Sessions and notification reads cascade; the schema is what decides. */
    db.prepare("DELETE FROM users WHERE id = ?").run(id);
    logAudit(db, auth.user.name, "Deleted account",
      target.email + (parcels ? ` (${parcels} parcels kept)` : ""));
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user), parcelsKept: parcels });
}

async function setPermission(req, res, auth) {
  const body = await readJson(req);
  const module = String(body.module ?? "");
  const role = String(body.role ?? "");
  const granted = body.granted === true || body.granted === 1 ? 1 : 0;

  const known = db.prepare("SELECT 1 AS ok FROM permissions WHERE module = ? AND role = ?").get(module, role);
  if (!known) return deny(res, 400, "Unknown module or role.");

  db.exec("BEGIN IMMEDIATE");
  try {
    db.prepare("UPDATE permissions SET granted = ? WHERE module = ? AND role = ?").run(granted, module, role);
    logAudit(db, auth.user.name, granted ? "Granted permission" : "Revoked permission",
             `${module} for ${role}`);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  sendJson(res, 200, { state: stateFor(db, auth.user) });
}

async function markRead(req, res, auth) {
  const body = await readJson(req);
  const keys = Array.isArray(body.keys) ? body.keys.slice(0, 500) : [];
  const insert = db.prepare(
    "INSERT OR IGNORE INTO notification_reads (user_id, key, at) VALUES (?, ?, ?)"
  );
  const now = new Date().toISOString();
  for (const key of keys) {
    if (typeof key === "string" && key.length <= 200) insert.run(auth.user.id, key, now);
  }
  sendJson(res, 200, { state: stateFor(db, auth.user) });
}

/* ---------------------------------------------------------------------------
   Router
--------------------------------------------------------------------------- */

/* Each entry names the roles that may call it. An empty list means any signed-in
   user; a route that forgets to declare roles is unreachable by construction. */
const ROUTES = [
  { method: "POST",   pattern: /^\/api\/session$/,              roles: null,      handler: signIn },
  { method: "DELETE", pattern: /^\/api\/session$/,              roles: null,      handler: signOut },
  { method: "GET",    pattern: /^\/api\/session$/,              roles: "any",     handler: (req, res, auth) => currentSession(req, res, auth) },
  { method: "GET",    pattern: /^\/api\/state$/,                roles: "any",     handler: (req, res, auth) => currentSession(req, res, auth) },

  { method: "POST",   pattern: /^\/api\/packages$/,             roles: ["warehouse", "admin"], handler: registerPackage },
  { method: "POST",   pattern: /^\/api\/packages\/load-all$/,   roles: ["warehouse", "admin"], handler: loadAllInStock },
  { method: "POST",   pattern: /^\/api\/packages\/depart-all$/, roles: ["warehouse", "admin"], handler: departAllLoaded },
  { method: "POST",   pattern: /^\/api\/packages\/([^/]+)\/receive$/, roles: ["warehouse", "admin"], handler: (req, res, auth, m) => receivePackage(req, res, auth, decodeURIComponent(m[1])) },
  { method: "POST",   pattern: /^\/api\/packages\/([^/]+)\/load$/,   roles: ["warehouse", "admin"], handler: (req, res, auth, m) => loadPackage(req, res, auth, decodeURIComponent(m[1])) },
  { method: "POST",   pattern: /^\/api\/packages\/([^/]+)\/depart$/, roles: ["warehouse", "admin"], handler: (req, res, auth, m) => departPackage(req, res, auth, decodeURIComponent(m[1])) },

  /* Correcting the record itself, rather than moving it along the workflow. */
  { method: "PATCH",  pattern: /^\/api\/packages\/([^/]+)$/,              roles: ["admin"], handler: (req, res, auth, m) => editPackage(req, res, auth, decodeURIComponent(m[1])) },
  { method: "DELETE", pattern: /^\/api\/packages\/([^/]+)$/,              roles: ["admin"], handler: (req, res, auth, m) => removeParcel(req, res, auth, decodeURIComponent(m[1])) },
  { method: "POST",   pattern: /^\/api\/packages\/([^/]+)\/rekey$/,      roles: ["admin"], handler: (req, res, auth, m) => rekeyParcel(req, res, auth, decodeURIComponent(m[1])) },
  { method: "POST",   pattern: /^\/api\/packages\/([^/]+)\/status$/,     roles: ["admin"], handler: (req, res, auth, m) => correctStatus(req, res, auth, decodeURIComponent(m[1])) },
  { method: "POST",   pattern: /^\/api\/packages\/([^/]+)\/history$/,    roles: ["admin"], handler: (req, res, auth, m) => addCheckpoint(req, res, auth, decodeURIComponent(m[1])) },
  { method: "DELETE", pattern: /^\/api\/packages\/([^/]+)\/history\/(\d+)$/, roles: ["admin"], handler: (req, res, auth, m) => removeCheckpoint(req, res, auth, decodeURIComponent(m[1]), m[2]) },

  { method: "POST",   pattern: /^\/api\/users$/,                roles: ["admin"], handler: createUser },
  { method: "POST",   pattern: /^\/api\/users\/([^/]+)\/toggle$/, roles: ["admin"], handler: (req, res, auth, m) => toggleUser(req, res, auth, decodeURIComponent(m[1])) },
  { method: "POST",   pattern: /^\/api\/users\/([^/]+)\/role$/, roles: ["admin"], handler: (req, res, auth, m) => changeUserRole(req, res, auth, decodeURIComponent(m[1])) },
  { method: "POST",   pattern: /^\/api\/users\/([^/]+)\/password$/, roles: ["admin"], handler: (req, res, auth, m) => setUserPassword(req, res, auth, decodeURIComponent(m[1])) },
  { method: "DELETE", pattern: /^\/api\/users\/([^/]+)$/,      roles: ["admin"], handler: (req, res, auth, m) => deleteUser(req, res, auth, decodeURIComponent(m[1])) },
  { method: "POST",   pattern: /^\/api\/permissions$/,          roles: ["admin"], handler: setPermission },

  { method: "POST",   pattern: /^\/api\/reads$/,                roles: "any",     handler: markRead },
];

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host ?? "localhost"}`);
  const pathname = url.pathname;

  try {
    if (pathname === "/api/health") {
      sendJson(res, 200, { ok: true, users: users(db).length });
      return;
    }

    if (pathname.startsWith("/api/")) {
      const route = ROUTES.find((r) => r.method === req.method && r.pattern.test(pathname));
      if (!route) {
        /* A known path with the wrong method gets 405; anything else is a 404. */
        const samePath = ROUTES.some((r) => r.pattern.test(pathname));
        deny(res, samePath ? 405 : 404, samePath ? "Method not allowed." : "No such endpoint.");
        return;
      }

      if (req.method !== "GET" && !originAllowed(req)) {
        deny(res, 403, "Cross-origin request refused.");
        return;
      }

      if (route.roles === null) {
        /* Public: sign in and sign out. */
        await route.handler(req, res, null);
        return;
      }

      const auth = authenticate(req);
      if (!auth) {
        deny(res, 401, "Sign in to continue.");
        return;
      }
      if (route.roles !== "any" && !route.roles.includes(auth.user.role)) {
        deny(res, 403, `The ${auth.user.role} role cannot perform this action.`);
        return;
      }
      await route.handler(req, res, auth, route.pattern.exec(pathname));
      return;
    }

    await serveStatic(req, res, pathname);
  } catch (error) {
    const status = Number(error?.status) >= 400 && Number(error?.status) < 500 ? error.status : 500;
    if (status === 500) console.error(req.method, pathname, error);
    deny(res, status, status === 500 ? "Internal server error." : String(error.message));
  }
});

pruneSessions();
server.listen(PORT, HOST, () => {
  /* Report the address the socket actually bound to, not the configured value:
     PORT=0 is legal and means "any free port", and printing the requested 0
     would send anyone reading the log to a port nothing is listening on. */
  const bound = server.address();
  const host = bound.address === "::" || bound.address === "0.0.0.0" ? "localhost" : bound.address;
  console.log(`Meridian Freight on http://${host}:${bound.port}`);
  console.log(`  app      /  (single-file build) or /index.html (source pages)`);
  console.log(`  data     ${DB_PATH}`);
});
