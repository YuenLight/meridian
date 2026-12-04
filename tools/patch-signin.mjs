/* Rewrites site/index.html - the sign-in page - so it authenticates against the
   server instead of comparing strings in the browser.

   Same asserted-patch approach as patch-console.mjs: every replacement must
   match exactly once, and the script ends by proving that no plaintext password
   and no client-written session survive.

   Usage: node tools/patch-signin.mjs */

import { readFileSync, writeFileSync, copyFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("../site/index.html", import.meta.url));
const BACKUP = fileURLToPath(new URL("../site/index.html.orig", import.meta.url));

const REPLACEMENTS = [
  {
    /* The passwords used to sit here and were prefilled into the form, which
       put them in the page source for anyone to read. They now live only as
       scrypt hashes in the database. The email stays as a convenience. */
    name: "ACCOUNTS keeps only what the form needs to label itself",
    find: `  var ACCOUNTS = {\n    customer: {\n      idLabel: "Tracking email",\n      placeholder: "you@example.com",\n      account: "nadia@example.com",\n      password: "parcel2026",\n      holder: "Nadia Rahman"\n    },\n    warehouse: {\n      idLabel: "Work email",\n      placeholder: "name@meridian.example",\n      account: "ops.dock@meridian.example",\n      password: "dock4471",\n      holder: "Ops Dock"\n    },\n    admin: {\n      idLabel: "Administrator email",\n      placeholder: "name@meridian.example",\n      account: "admin@meridian.example",\n      password: "admin2026",\n      holder: "Ada Wong"\n    }\n  };`,
    replace: `  /* Only what the form itself needs: which account the tab is named after and
     how to label its fields. The passwords are gone from the client entirely -
     they exist as scrypt hashes in the database, and the browser never holds
     one except while it is being typed. The account here is a convenience
     prefill, not a credential. */
  var ACCOUNTS = {
    customer: {
      idLabel: "Tracking email",
      placeholder: "you@example.com",
      account: "nadia@example.com"
    },
    warehouse: {
      idLabel: "Work email",
      placeholder: "name@meridian.example",
      account: "ops.dock@meridian.example"
    },
    admin: {
      idLabel: "Administrator email",
      placeholder: "name@meridian.example",
      account: "admin@meridian.example"
    }
  };`,
  },

  {
    name: "the password field is no longer prefilled",
    find: `    els.accountId.value = account.account;\n    els.passphrase.value = account.password;\n`,
    replace: `    els.accountId.value = account.account;\n    els.passphrase.value = "";\n`,
  },

  {
    /* The whole exchange, replaced. The client used to compare the submitted
       password against a constant and then write its own session into
       localStorage, which meant anyone could type a session into devtools and
       become an administrator. The server now decides, and the session it hands
       back is an HttpOnly cookie this script cannot read or forge. */
    name: "checkCredentials asks the server",
    find: `  async function checkCredentials(credentials) {\n    var expected = ACCOUNTS[activeRole];\n    setStatus("info", "Checking " + activeRole + " credentials");\n\n    els.submit.disabled = true;\n    els.submit.classList.add("is-checking");\n    els.submitLabel.textContent = "Checking credentials";\n\n    await wait(reducedMotion.matches ? 250 : 1100);\n\n    els.submit.disabled = false;\n    els.submit.classList.remove("is-checking");\n    els.submitLabel.textContent = "Sign in";\n\n    var matches =\n      credentials.account.toLowerCase() === expected.account.toLowerCase() &&\n      credentials.password === expected.password;\n\n    if (matches) {\n      var portal = activeRole === "customer" ? "customer portal"\n        : activeRole === "warehouse" ? "warehouse console"\n        : "administrator console";\n      setStatus("ok", "Access granted for the " + activeRole + " role. Opening the " +\n        portal + ".");\n\n      // The session is the only thing that carries the role across pages. The\n      // console verifies it on load and refuses to render without one; the role\n      // in the URL is a convenience for the demo, not a second source of truth.\n      try {\n        window.localStorage.setItem("mf-session", JSON.stringify({\n          role: activeRole,\n          name: expected.holder,\n          email: expected.account,\n          at: new Date().toISOString(),\n          logged: false\n        }));\n      } catch (err) { /* private mode: the console falls back to the URL role */ }\n\n      window.setTimeout(function () {\n        window.__mfGo("console", "role=" + activeRole);\n      }, 420);\n      return;\n    }\n\n    var mismatch = "Those details do not match a " + activeRole + " account.";`,
    replace: `  function reject(message) {\n    setStatus("error", message);\n    els.passError.textContent = message;\n    els.passphrase.setAttribute("aria-invalid", "true");\n\n    if (!reducedMotion.matches) {\n      els.label.classList.remove("is-rejected");\n      void els.label.offsetWidth; // restart the shake\n      els.label.classList.add("is-rejected");\n    }\n  }\n\n  async function checkCredentials(credentials) {\n    setStatus("info", "Checking " + activeRole + " credentials");\n\n    els.submit.disabled = true;\n    els.submit.classList.add("is-checking");\n    els.submitLabel.textContent = "Checking credentials";\n\n    /* The delay is presentation only, so the scan bar has long enough to read\n       as work happening. The check itself is the request below. Both run at\n       once and the slower one wins. */\n    var scan = wait(reducedMotion.matches ? 250 : 1100);\n\n    var response = null;\n    var data = null;\n    try {\n      response = await window.fetch("/api/session", {\n        method: "POST",\n        headers: { "Content-Type": "application/json" },\n        body: JSON.stringify({ email: credentials.account, password: credentials.password }),\n        credentials: "same-origin"\n      });\n      data = await response.json();\n    } catch (err) {\n      response = null;\n    }\n\n    await scan;\n\n    els.submit.disabled = false;\n    els.submit.classList.remove("is-checking");\n    els.submitLabel.textContent = "Sign in";\n\n    if (!response) {\n      reject("The server is unreachable. Start it with node server/server.mjs, then reload.");\n      return;\n    }\n\n    if (response.ok) {\n      /* The three tabs are three different consoles, so a successful sign-in\n         under the wrong tab is refused rather than quietly opening a console\n         the person did not ask for. This mirrors the old per-role account\n         check, now enforced by the role the server reports. */\n      if (data.user.role !== activeRole) {\n        try {\n          await window.fetch("/api/session", { method: "DELETE", credentials: "same-origin" });\n        } catch (err) { /* the session expires on its own */ }\n        reject("That account is a " + data.user.role + " account, not " + activeRole +\n          ". Choose the matching tab.");\n        return;\n      }\n\n      var portal = activeRole === "customer" ? "customer portal"\n        : activeRole === "warehouse" ? "warehouse console"\n        : "administrator console";\n      setStatus("ok", "Access granted for the " + activeRole + " role. Opening the " +\n        portal + ".");\n\n      /* No session is written here. The server set an HttpOnly cookie that this\n         page cannot read, which is the point: the console asks the server who\n         is signed in rather than trusting anything kept in the browser. */\n      window.setTimeout(function () {\n        window.__mfGo("console", "");\n      }, 420);\n      return;\n    }\n\n    var mismatch = (data && data.error) || ("Those details do not match a " + activeRole + " account.");`,
  },

  {
    /* The page used to print the three demo passwords next to the form. Taking
       them out of the JavaScript and leaving them in the markup would have been
       a contradiction, so the note now names the accounts and points at the
       README, which is not served to a browser. */
    name: "the demo password note stops printing passwords",
    find: /      Demo accounts\. Customer:[\s\S]*?admin2026<\/code>\.\n/,
    replace: `      Demo accounts, one per role. Customer: <code>nadia@example.com</code>.
        Warehouse: <code>ops.dock@meridian.example</code>.
        Admin: <code>admin@meridian.example</code>.
        The passwords are seeded in the database and listed in the project README.
`,
  },

  {
    /* The old tail of checkCredentials: the mismatch path and the shake. The
       shake moved into reject(), so what remains after the new body's own
       rejection handling is the closing brace. */
    name: "checkCredentials tail folded into reject()",
    find: `    setStatus("error", mismatch);\n    els.passError.textContent = mismatch;\n    els.passphrase.setAttribute("aria-invalid", "true");\n\n    if (!reducedMotion.matches) {\n      els.label.classList.remove("is-rejected");\n      void els.label.offsetWidth; // restart the shake\n      els.label.classList.add("is-rejected");\n    }\n  }\n`,
    replace: `    reject(mismatch);\n  }\n`,
  },

  {
    /* A rejected sign-in used to blank the whole panel.

       The entrance block declares `.label { opacity: 0 }` and relies on the
       `print` animation (fill mode `both`) to hold opacity at 1 afterwards.
       `reject()` adds `.is-rejected`, and that rule's specificity (0-2-0)
       beats `.label` (0-1-0), so it REPLACES `print` outright. reject's
       keyframes animate transform only and set no fill mode, so the element
       falls straight back to the base rule: opacity 0.

       The error message lives inside the panel, so it vanished with it - a
       wrong password, a wrong tab, or a server that was never started all
       produced a blank form and no explanation. This is pre-existing in the
       source file, but rewiring the page to an API made "the server is
       unreachable" a common path rather than an impossible one.

       Pinning opacity on the shake keeps the panel on screen so the reason
       for the rejection can actually be read. */
    name: "a rejected sign-in shows its message instead of blanking the panel",
    find: `.label.is-rejected { animation: reject 0.42s var(--ease-out); }\n`,
    replace: `.label.is-rejected { animation: reject 0.42s var(--ease-out); opacity: 1; }\n`,
  },
];

if (!existsSync(BACKUP)) copyFileSync(FILE, BACKUP);

let file = readFileSync(FILE, "utf8");
const failures = [];

for (const { name, find, replace } of REPLACEMENTS) {
  const count = typeof find === "string"
    ? file.split(find).length - 1
    : (file.match(new RegExp(find.source, find.flags.includes("g") ? find.flags : find.flags + "g")) ?? []).length;
  if (count !== 1) {
    failures.push(`${name}: expected 1 match, found ${count}`);
    continue;
  }
  file = file.replace(find, () => replace);
  console.log(`  applied  ${name}`);
}

if (failures.length) {
  console.error("\nPATCH FAILED, nothing written:");
  for (const f of failures) console.error("  " + f);
  process.exit(1);
}

const LEFTOVERS = [
  [/parcel2026|dock4471|admin2026/, "a demo password is still in the page source"],
  [/(?:expected|account)\.password/, "the client still compares a password itself"],
  [/\bholder\b/, "an ACCOUNTS.holder reference survived"],
  [/mf-session/, "the page still writes its own session"],
  [/role=" \+ activeRole|"role=" \+/, "the ?role= hand-off survived"],
];

const stillThere = LEFTOVERS.filter(([re]) => re.test(file)).map(([, label]) => label);
if (stillThere.length) {
  console.error("\nPATCH INCOMPLETE, nothing written:");
  for (const s of stillThere) console.error("  " + s);
  process.exit(1);
}

writeFileSync(FILE, file);
console.log(`\nsite/index.html patched (${file.length} bytes).`);
console.log("localStorage use remaining:", (file.match(/localStorage\.\w+\(/g) ?? ["none"]).join(", "));
