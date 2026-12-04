/* Rewrites site/console.html so the console talks to the API instead of
   localStorage.

   Written as an asserted patch script rather than a series of hand edits
   because the file is 2,400 lines with base64 fonts in it: a silent miss would
   be invisible. Every replacement must match exactly once, and the script ends
   by asserting that nothing from the old storage layer survives. Re-running it
   on an already-patched file fails loudly rather than doubling the change.

   Usage: node tools/patch-console.mjs */

import { readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("../site/console.html", import.meta.url));
const BACKUP = fileURLToPath(new URL("../site/console.html.orig", import.meta.url));

/* ---------------------------------------------------------------------------
   The client-side API layer that replaces readStore / writeStore / readSession
   / writeSession / seed.
--------------------------------------------------------------------------- */
const API_LAYER = `  /* ======================================================================
     The API

     This console used to keep its whole state in localStorage under
     \`mf-state-v1\` and mirror its session under \`mf-session\`. Both are gone.
     State now lives in SQLite behind the API, and the session is an HttpOnly
     cookie this page cannot read, so no script here can promote itself to
     another role.

     Every write answers with the authoritative state, so the client adopts it
     wholesale and never has to merge two views of the same record.
     ====================================================================== */

  async function api(method, path, body) {
    var options = { method: method, credentials: "same-origin" };
    if (body !== undefined) {
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(body);
    }

    var response;
    try {
      response = await window.fetch("/api" + path, options);
    } catch (err) {
      throw new Error("The server is unreachable. Start it with node server/server.mjs, then reload.");
    }

    var data = null;
    try { data = await response.json(); } catch (err) { data = null; }

    if (!response.ok) {
      throw new Error((data && data.error) || "The request failed.");
    }
    return data;
  }

  /* A write. The state the server returns is the state from now on. */
  async function push(method, path, body) {
    var data = await api(method, path, body);
    if (data && data.state) state = data.state;
    return data;
  }

  /* Boot. The cookie authenticates the request, so one call answers both "who
     is signed in" and "what may they see". There is deliberately no URL
     fallback: \`?role=admin\` used to open the administrator console by itself. */
  async function loadSession() {
    try {
      return await api("GET", "/session");
    } catch (err) {
      return null;
    }
  }

  async function signOut() {
    try { await api("DELETE", "/session"); } catch (err) { /* leaving anyway */ }
  }`;

/* ---------------------------------------------------------------------------
   Replacements. `find` is an exact string or a RegExp; each must match once.
--------------------------------------------------------------------------- */
const REPLACEMENTS = [
  {
    name: "IIFE becomes async, store keys dropped",
    find: `(function () {\n  "use strict";\n\n  var STORE_KEY = "mf-state-v1";\n  var SESSION_KEY = "mf-session";\n`,
    replace: `/* The console is async now: it starts by asking the API who is signed in,
   which means the whole module body has to be able to await. */
(async function () {\n  "use strict";\n`,
  },

  {
    name: "storage + seed replaced by the API layer",
    find: /  function readStore\(\) \{[\s\S]*?\n  \/\* =+\n     Helpers/,
    replace: `${API_LAYER}\n\n  /* ======================================================================\n     Helpers`,
  },

  {
    name: "boot reads the session from the cookie",
    find: `  var session = readSession();\n  if (!session) {\n    window.__mfGo("signin");\n    return;\n  }\n\n  var state = readStore();\n`,
    replace: `  var boot = await loadSession();\n  if (!boot) {\n    window.__mfGo("signin");\n    return;\n  }\n\n  var session = boot.user;\n  var state = boot.state;\n`,
  },

  {
    name: "local audit logging removed (the server writes the audit trail)",
    find: /  function log\(action, target\) \{[\s\S]{0,400}?\n  \}\n\n/,
    replace: "",
  },

  {
    name: "registerInbound becomes an API write",
    find: `  function registerInbound(form) {`,
    replace: `  async function registerInbound(form) {`,
  },
  {
    name: "registerInbound no longer mutates local state",
    find: `    state.packages.push(pkg);\n    log("Registered inbound package", id);\n    writeStore();\n\n    setFlash("ok", id + " registered. "`,
    replace: `    try {\n      await push("POST", "/packages", {\n        id: id, consignee: consignee, email: email, destination: destination,\n        pieces: pieces, weight: pkg.weight, handling: pkg.handling\n      });\n    } catch (err) {\n      showStatus("error", err.message);\n      return;\n    }\n\n    setFlash("ok", id + " registered. "`,
  },

  {
    name: "loadToRun becomes an API write",
    find: `  function loadToRun(id) {\n    var pkg = findPackage(id);\n    if (!pkg || IN_STOCK.indexOf(pkg.status) < 0) return;\n    var run = nextRun();\n    pkg.status = "loaded";\n    pkg.history.push({ at: new Date().toISOString(), label: "Loaded onto run " + run, place: "Kwai Chung T4" });\n    log("Loaded parcel to run " + run, pkg.id);\n    writeStore();\n    setFlash("ok", pkg.id + " loaded onto run " + run + ". It stays in stock until the run departs.");\n    render();\n  }\n`,
    replace: `  async function loadToRun(id) {\n    var pkg = findPackage(id);\n    if (!pkg || IN_STOCK.indexOf(pkg.status) < 0) return;\n\n    var run;\n    try {\n      run = (await push("POST", "/packages/" + encodeURIComponent(id) + "/load")).run;\n    } catch (err) {\n      showStatus("error", err.message);\n      return;\n    }\n\n    setFlash("ok", pkg.id + " loaded onto run " + run + ". It stays in stock until the run departs.");\n    render();\n  }\n`,
  },

  {
    name: "departPackage helper replaced by depart (the bulk path moved server-side)",
    find: `  /* One departure path for both the single and the bulk action, so a run leaves\n     the same trail either way: the terminal, then the first hub it sorts at. */\n  function departPackage(pkg, run, at) {\n    pkg.status = "departed";\n    pkg.history.push({ at: at, label: "Left the terminal on run " + run, place: "Kwai Chung T4" });\n    pkg.history.push({\n      at: at,\n      label: "Sorted at " + HUBS[Math.floor(Math.random() * HUBS.length)],\n      place: "In transit"\n    });\n  }\n\n  function depart(id) {\n    var pkg = findPackage(id);\n    if (!pkg || pkg.status !== "loaded") return;\n    var run = nextRun();\n    departPackage(pkg, run, new Date().toISOString());\n    log("Departed run " + run, pkg.id);\n    writeStore();\n    setFlash("ok", pkg.id + " has left on run " + run + ". Out of stock, and the customer can see it moving.");\n    render();\n  }\n`,
    replace: `  /* The single and the bulk departure now share one server-side path, so a run\n     leaves the same trail either way: the terminal, then the hub it sorts at. */\n  async function depart(id) {\n    var pkg = findPackage(id);\n    if (!pkg || pkg.status !== "loaded") return;\n\n    var run;\n    try {\n      run = (await push("POST", "/packages/" + encodeURIComponent(id) + "/depart")).run;\n    } catch (err) {\n      showStatus("error", err.message);\n      return;\n    }\n\n    setFlash("ok", pkg.id + " has left on run " + run + ". Out of stock, and the customer can see it moving.");\n    render();\n  }\n`,
  },

  {
    name: "addUser becomes an API write and reports the one-time password",
    find: `  function addUser(form) {`,
    replace: `  async function addUser(form) {`,
  },
  {
    name: "addUser stops pushing to local state",
    find: `    state.users.push({\n      id: "u-" + Date.now(),\n      name: name,\n      email: email,\n      role: role,\n      active: true,\n      lastActive: new Date().toISOString()\n    });\n    log("Created account", email + " (" + ROLE_NAME[role] + ")");\n    writeStore();\n    setFlash("ok", "Account created for " + email + " as " + ROLE_NAME[role] +\n      ". The first password is set by the administrator at hand-off.");\n`,
    replace: `    var created;\n    try {\n      created = await push("POST", "/users", { name: name, email: email, role: role });\n    } catch (err) {\n      showStatus("error", err.message);\n      return;\n    }\n\n    setFlash("ok", "Account created for " + email + " as " + ROLE_NAME[role] +\n      ". First password: " + created.temporaryPassword + " — shown once, so pass it on now.");\n`,
  },

  {
    name: "toggleUser becomes an API write",
    find: `  function toggleUser(id) {\n    for (var i = 0; i < state.users.length; i++) {\n      if (state.users[i].id !== id) continue;\n      var u = state.users[i];\n      u.active = !u.active;\n      log(u.active ? "Restored account" : "Suspended account", u.email);\n      writeStore();\n      setFlash(u.active ? "ok" : "info",\n        u.email + (u.active ? " is active again. Sign-in is allowed." : " is suspended. Sign-in is refused."));\n      render();\n      return;\n    }\n  }\n`,
    replace: `  async function toggleUser(id) {\n    var target = state.users.filter(function (u) { return u.id === id; })[0];\n    if (!target) return;\n\n    try {\n      await push("POST", "/users/" + encodeURIComponent(id) + "/toggle");\n    } catch (err) {\n      showStatus("error", err.message);\n      return;\n    }\n\n    var nowActive = state.users.filter(function (u) { return u.id === id; })[0].active;\n    setFlash(nowActive ? "ok" : "info",\n      target.email + (nowActive ? " is active again. Sign-in is allowed." : " is suspended. Sign-in is refused."));\n    render();\n  }\n`,
  },

  {
    name: "changeRole becomes an API write",
    find: `  function changeRole(id, role) {\n    for (var i = 0; i < state.users.length; i++) {\n      if (state.users[i].id !== id) continue;\n      var u = state.users[i];\n      if (u.role === role) return;\n      var from = ROLE_NAME[u.role];\n      u.role = role;\n      log("Changed role from " + from + " to " + ROLE_NAME[role], u.email);\n      writeStore();\n      setFlash("ok", u.email + " is now " + ROLE_NAME[role] + ", previously " + from + ".");\n      render();\n      return;\n    }\n  }\n`,
    replace: `  async function changeRole(id, role) {\n    var target = state.users.filter(function (u) { return u.id === id; })[0];\n    if (!target || target.role === role) return;\n    var from = ROLE_NAME[target.role];\n\n    try {\n      await push("POST", "/users/" + encodeURIComponent(id) + "/role", { role: role });\n    } catch (err) {\n      showStatus("error", err.message);\n      return;\n    }\n\n    setFlash("ok", target.email + " is now " + ROLE_NAME[role] + ", previously " + from + ".");\n    render();\n  }\n`,
  },

  {
    name: "setPermission becomes an API write",
    find: `  function setPermission(mod, role, granted) {\n    state.permissions[mod][role] = granted;\n    var modName = "";\n    for (var i = 0; i < MODULES.length; i++) if (MODULES[i].key === mod) modName = MODULES[i].name;\n    log(granted ? "Granted permission" : "Revoked permission", modName + " for " + ROLE_NAME[role]);\n    writeStore();\n  }\n`,
    replace: `  async function setPermission(mod, role, granted) {\n    try {\n      await push("POST", "/permissions", { module: mod, role: role, granted: granted });\n    } catch (err) {\n      showStatus("error", err.message);\n      return;\n    }\n    render();\n  }\n`,
  },

  {
    /* The footer made a claim that was true of the localStorage build and is
       false of this one. Leaving it would be a lie in the interface rather
       than a missing feature. */
    name: "the console footer stops claiming records are browser-only",
    find: `  <span id="foot-meta">Demo build. Records live in this browser only.</span>`,
    replace: `  <span id="foot-meta">Demo build. Records are stored server-side in SQLite.</span>`,
  },

  {
    /* Departure now picks its hub on the server, so the client-side hub list is
       left with no reader. Removing it here keeps the change reversible: the
       orphan is exactly the one this patch created. */
    name: "the hub list orphaned by the server-side departure path is dropped",
    find: `  var IN_STOCK = ["received", "stored"];\n  var HUBS = ["Tuen Mun sort hub", "Kowloon Bay depot", "Airport cargo terminal"];\n`,
    replace: `  var IN_STOCK = ["received", "stored"];\n`,
  },

  {
    name: "the once-only client sign-in bookkeeping is gone",
    find: `  /* --- sign in as this session, once --- */\n  if (!session.logged) {\n    session.logged = true;\n    writeSession(session);\n    log("Signed in", session.email + " (" + ROLE_NAME[session.role] + ")");\n    writeStore();\n  }\n\n`,
    replace: `  /* The sign-in itself is recorded by the server at the moment the session is
     created, so there is nothing to log here. */\n\n`,
  },

  {
    name: "sign out clears the server session",
    find: `  $("sign-out").addEventListener("click", function () {\n    try { window.localStorage.removeItem(SESSION_KEY); } catch (err) { /* private mode */ }\n    window.__mfGo("signin");\n  });`,
    replace: `  $("sign-out").addEventListener("click", async function () {\n    await signOut();\n    window.__mfGo("signin");\n  });`,
  },

  {
    name: "the bulk actions call the bulk endpoints",
    find: `  $("work").addEventListener("click", function (event) {\n    var el = event.target;\n\n    if (el.closest("[data-action='read-all']")) {\n      each(notifications(), function (n) { if (state.read.indexOf(n.key) < 0) state.read.push(n.key); });\n      writeStore();\n      setFlash("ok", "All notifications marked as read.");\n      render();\n      return;\n    }\n\n    if (el.closest("[data-action='load-all']")) {\n      var ready = inStock();\n      if (!ready.length) return;\n      var run = nextRun();\n      each(ready, function (p) {\n        p.status = "loaded";\n        p.history.push({ at: new Date().toISOString(), label: "Loaded onto run " + run, place: "Kwai Chung T4" });\n      });\n      log("Loaded parcels to run " + run, ready.length + " parcels");\n      writeStore();\n      setFlash("ok", ready.length + " parcel" + (ready.length === 1 ? "" : "s") + " loaded onto run " + run + ".");\n      render();\n      return;\n    }\n\n    if (el.closest("[data-action='depart-all']")) {\n      var loaded = state.packages.filter(function (p) { return p.status === "loaded"; });\n      if (!loaded.length) return;\n      var run2 = nextRun();\n      var now = new Date().toISOString();\n      each(loaded, function (p) { departPackage(p, run2, now); });\n      log("Departed run " + run2, loaded.length + " parcels");\n      writeStore();\n      setFlash("ok", "Run " + run2 + " departed with " + loaded.length + " parcel" +\n        (loaded.length === 1 ? "" : "s") + ". Stock updated.");\n      render();\n      return;\n    }\n`,
    replace: `  $("work").addEventListener("click", async function (event) {\n    var el = event.target;\n\n    if (el.closest("[data-action='read-all']")) {\n      var keys = unread().map(function (n) { return n.key; });\n      try {\n        await push("POST", "/reads", { keys: keys });\n      } catch (err) {\n        showStatus("error", err.message);\n        return;\n      }\n      setFlash("ok", "All notifications marked as read.");\n      render();\n      return;\n    }\n\n    if (el.closest("[data-action='load-all']")) {\n      var result;\n      try {\n        result = await push("POST", "/packages/load-all");\n      } catch (err) {\n        showStatus("error", err.message);\n        return;\n      }\n      setFlash("ok", result.count + " parcel" + (result.count === 1 ? "" : "s") +\n        " loaded onto run " + result.run + ".");\n      render();\n      return;\n    }\n\n    if (el.closest("[data-action='depart-all']")) {\n      var departed;\n      try {\n        departed = await push("POST", "/packages/depart-all");\n      } catch (err) {\n        showStatus("error", err.message);\n        return;\n      }\n      setFlash("ok", "Run " + departed.run + " departed with " + departed.count + " parcel" +\n        (departed.count === 1 ? "" : "s") + ". Stock updated.");\n      render();\n      return;\n    }\n`,
  },

  {
    name: "the Users screen remembers a half-pressed Delete",
    find: `  var trackResult = null;    // last tracked id, so a re-render keeps the card

  function setFlash(kind, text) { flash = { kind: kind, text: text }; }
`,
    replace: `  var trackResult = null;    // last tracked id, so a re-render keeps the card
  var pendingDelete = null;  // account whose Delete button is asking for a second click

  function setFlash(kind, text) { flash = { kind: kind, text: text }; }
`,
  },

  {
    /* An account is not a parcel: suspending one is a click, removing one is a
       click and a confirmation. The confirmation is the same button asking
       again, because that is the only pattern this console has - it opens no
       dialogs, and a native confirm() would be the only modal in the product. */
    name: "each account row gains reset-password and delete",
    find: `        '<td><button class="btn btn--ghost btn--sm" type="button" data-toggle="' + esc(u.id) + '">' +
          (u.active ? "Suspend" : "Restore") + "</button></td>" +
`,
    replace: `        '<td><div class="actions">' +
          '<button class="btn btn--ghost btn--sm" type="button" data-toggle="' + esc(u.id) + '">' +
            (u.active ? "Suspend" : "Restore") + "</button>" +
          '<button class="btn btn--ghost btn--sm" type="button" data-password="' + esc(u.id) + '">' +
            "Reset password</button>" +
          '<button class="btn btn--ghost btn--sm" type="button" data-delete="' + esc(u.id) + '">' +
            (pendingDelete === u.id ? "Confirm delete" : "Delete") + "</button>" +
        "</div></td>" +
`,
  },

  {
    name: "the Users screen says what resetting and deleting actually do",
    find: `        "Accounts on the system and the role each one holds. Sign-in is refused for a suspended account.") +
`,
    replace: `        "Accounts on the system and the role each one holds. Sign-in is refused for a suspended " +
        "account. Resetting a password signs that account out everywhere and shows the new one once; " +
        "deleting an account keeps the parcels registered under its address.") +
`,
  },

  {
    name: "resetPassword and removeUser are API writes",
    find: `    setFlash("ok", target.email + " is now " + ROLE_NAME[role] + ", previously " + from + ".");
    render();
  }

  async function setPermission(mod, role, granted) {
`,
    replace: `    setFlash("ok", target.email + " is now " + ROLE_NAME[role] + ", previously " + from + ".");
    render();
  }

  /* A reset issues a fresh one-time value, which is the only shape a password
     can arrive in here: there is no mail delivery in this project, so the
     server returns it once and the administrator passes it on. */
  async function resetPassword(id) {
    var target = state.users.filter(function (u) { return u.id === id; })[0];
    if (!target) return;

    var result;
    try {
      result = await push("POST", "/users/" + encodeURIComponent(id) + "/password");
    } catch (err) {
      showStatus("error", err.message);
      return;
    }

    setFlash("ok", "New password for " + target.email + ": " + result.temporaryPassword +
      " - shown once, so pass it on now. Their other sessions were signed out.");
    render();
  }

  /* Two clicks, and the first one only arms the second. The parcels registered
     under the address are not touched, which is what the flash says. */
  async function removeUser(id) {
    var target = state.users.filter(function (u) { return u.id === id; })[0];
    pendingDelete = null;

    var result;
    try {
      result = await push("DELETE", "/users/" + encodeURIComponent(id));
    } catch (err) {
      showStatus("error", err.message);
      render();
      return;
    }

    var kept = result.parcelsKept;
    setFlash("info", (target ? target.email : "The account") + " was deleted." +
      (kept ? " " + kept + " parcel" + (kept === 1 ? "" : "s") + " under that address " +
        (kept === 1 ? "was" : "were") + " kept." : ""));
    render();
  }

  async function setPermission(mod, role, granted) {
`,
  },

  {
    name: "the work area disarms a stale delete confirmation",
    find: `  $("work").addEventListener("click", async function (event) {
    var el = event.target;

    if (el.closest("[data-action='read-all']")) {
`,
    replace: `  $("work").addEventListener("click", async function (event) {
    var el = event.target;

    /* A confirmation that survived the next click would be a button that
       removes an account nobody is thinking about any more, so anything other
       than the second half of the same confirmation cancels it. */
    var confirming = el.closest("[data-delete]");
    if (!confirming || confirming.dataset.delete !== pendingDelete) pendingDelete = null;

    if (el.closest("[data-action='read-all']")) {
`,
  },

  {
    name: "the account buttons reach those two writes",
    find: `    var toggle = el.closest("[data-toggle]");
    if (toggle) { toggleUser(toggle.dataset.toggle); return; }

    var track = el.closest("[data-track]");
`,
    replace: `    var toggle = el.closest("[data-toggle]");
    if (toggle) { toggleUser(toggle.dataset.toggle); return; }

    var password = el.closest("[data-password]");
    if (password) { resetPassword(password.dataset.password); return; }

    var remove = el.closest("[data-delete]");
    if (remove) {
      if (pendingDelete !== remove.dataset.delete) {
        var doomed = state.users.filter(function (u) { return u.id === remove.dataset.delete; })[0];
        pendingDelete = remove.dataset.delete;
        setFlash("info", "Click Delete again to remove " + (doomed ? doomed.email : "that account") +
          ", or do anything else to cancel. Nothing has been removed yet.");
        render();
        return;
      }
      removeUser(remove.dataset.delete);
      return;
    }

    var track = el.closest("[data-track]");
`,
  },
];

/* ---------------------------------------------------------------------------
   Apply
--------------------------------------------------------------------------- */

if (!existsSync(BACKUP)) copyFileSync(FILE, BACKUP);

let file = readFileSync(FILE, "utf8");
const failures = [];

for (const { name, find, replace } of REPLACEMENTS) {
  if (find instanceof RegExp) {
    const matches = file.match(new RegExp(find.source, find.flags.includes("g") ? find.flags : find.flags + "g"));
    const count = matches ? matches.length : 0;
    if (count !== 1) {
      failures.push(`${name}: expected 1 match, found ${count}`);
      continue;
    }
    file = file.replace(find, () => replace);
  } else {
    const count = file.split(find).length - 1;
    if (count !== 1) {
      failures.push(`${name}: expected 1 match, found ${count}`);
      continue;
    }
    file = file.replace(find, () => replace);
  }
  console.log(`  applied  ${name}`);
}

if (failures.length) {
  console.error("\nPATCH FAILED, nothing written:");
  for (const f of failures) console.error("  " + f);
  process.exit(1);
}

/* Nothing from the old storage layer may survive. These are the assertions that
   make a partial patch impossible to miss. */
const LEFTOVERS = [
  [/\bwriteStore\(/, "writeStore( still called"],
  [/\breadStore\(/, "readStore( still called"],
  [/\breadSession\(/, "readSession( still called"],
  [/\bwriteSession\(/, "writeSession( still called"],
  [/SESSION_KEY/, "SESSION_KEY still referenced"],
  [/STORE_KEY/, "STORE_KEY still referenced"],
  [/\blog\(/, "the local log() helper is still called"],
  [/\bdepartPackage\(/, "departPackage( still called"],
  [/\bHUBS\b/, "the orphaned HUBS list survived"],
  [/live in this browser only/, "the console still claims records are browser-only"],
  [/function seed\(\)/, "the client-side seed() survived"],
];

const stillThere = LEFTOVERS.filter(([re]) => re.test(file)).map(([, label]) => label);
if (stillThere.length) {
  console.error("\nPATCH INCOMPLETE, nothing written:");
  for (const s of stillThere) console.error("  " + s);
  process.exit(1);
}

writeFileSync(FILE, file);
console.log(`\nsite/console.html patched (${file.length} bytes).`);
console.log("Remaining localStorage use:");
const stores = file.match(/localStorage\.\w+\([^)]*\)/g) ?? [];
console.log(stores.length ? stores.map((s) => "  " + s).join("\n") : "  none");
