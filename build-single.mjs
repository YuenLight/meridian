/* Rebuilds public/meridian.html: the three pages under site/, base64-encoded
   into the shell so one file can carry the whole system.

   The shell mounts each page in an iframe with srcdoc, which inherits the
   parent's origin, so a page inside it is same-origin with the API and its
   fetch carries the session cookie. The pages travel as text rather than as
   inlined markup because each is a complete document with its own <head>;
   srcdoc is what lets three of them live in one file.

   The build is deliberately dumb - read three files, encode them, substitute
   them into the template, write one file - because this is the step that
   decides what a deployment actually serves, and anything cleverer would have
   to be trusted.

   Usage: node build-single.mjs */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const SHELL = fileURLToPath(new URL("tools/shell.template.html", import.meta.url));
const OUT = fileURLToPath(new URL("public/meridian.html", import.meta.url));

/* Key -> source page. The keys are the routes the shell knows: #/signin,
   #/console, #/network. */
const PAGES = [
  ["signin", "index.html"],
  ["console", "console.html"],
  ["network", "network.html"],
];

const MARKER = "/*__DOCS__*/";

const shell = readFileSync(SHELL, "utf8");
if (!shell.includes(MARKER)) {
  console.error(`${SHELL} has no ${MARKER} for the pages to be substituted into.`);
  process.exit(1);
}

/* Whatever the template uses, so the built file is not a mix of two. */
const EOL = shell.includes("\r\n") ? "\r\n" : "\n";

const entries = PAGES.map(([key, name]) => {
  const page = readFileSync(fileURLToPath(new URL(`site/${name}`, import.meta.url)), "utf8");
  /* base64 of the UTF-8 bytes. The alphabet holds no quote and no backslash, so
     the payload needs no JavaScript string escaping and the page cannot break
     out of the literal. */
  const payload = Buffer.from(page, "utf8").toString("base64");
  console.log(`  ${key.padEnd(8)} site/${name} ${String(page.length).padStart(7)} chars -> ${payload.length} base64`);
  return `  "${key}": "${payload}"`;
});

const built = shell.replace(MARKER, entries.join("," + EOL));
writeFileSync(OUT, built);

console.log(`\npublic/meridian.html written (${built.length} bytes).`);
console.log("Serve it with: node server/server.mjs");
