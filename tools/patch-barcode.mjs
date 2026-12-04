/* Gives every package a real barcode.

   The console already had a `.barcode` div beside the tracking ID, painted with
   a repeating-linear-gradient: the same stripes for every parcel, derived from
   nothing, `aria-hidden` so assistive technology skipped it. It carried the
   shape of a waybill without carrying any data.

   This replaces it with the ID encoded as Code 128 subset B - what a shipping
   label carries and what a handheld scanner expects - drawn as SVG so the bars
   are exact module widths rather than a texture.

   Kept as its own asserted script, like tools/patch-console.mjs, because
   site/console.html is 2,400 lines with base64 fonts in it and a silent miss
   would be invisible. Every replacement must match exactly once and nothing is
   written unless all of them do.

   Run it after patch-console.mjs, then rebuild:

     cp site/console.html.orig site/console.html
     node tools/patch-console.mjs
     node tools/patch-barcode.mjs
     node build-single.mjs

   Usage: node tools/patch-barcode.mjs */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("../site/console.html", import.meta.url));
const MARKER = "function barcodeBars(id)";

/* ---------------------------------------------------------------------------
   The encoder. ES5 style and string concatenation, to match the page it lands
   in: this code runs in the same script block as the rest of the console.
--------------------------------------------------------------------------- */

const BARCODE_CODE = `  /* ======================================================================
     Barcode: Code 128 subset B

     The tracking ID was already printed next to a .barcode div painted with a
     repeating-linear-gradient: identical stripes for every parcel, derived from
     nothing. This is the same label carrying the ID as bars a scanner reads.

     Each symbol is six element widths (bar, space, bar, space, bar, space)
     summing to 11 modules; the stop symbol is seven summing to 13. The check
     symbol is mod 103 over (start + value x position), so a scanner rejects a
     smudged or truncated label instead of reading it as a different parcel.
     That matters here: the ID is the only thing that identifies a shipment.

     Drawn as SVG, one <rect> per bar: sharp at any size and in print, and every
     bar is an exact module count, so the output can be verified by counting
     rather than by eye.
     ====================================================================== */

  var CODE128 = [
    "212222", "222122", "222221", "121223", "121322", "131222", "122213", "122312",
    "132212", "221213", "221312", "231212", "112232", "122132", "122231", "113222",
    "123122", "123221", "223211", "221132", "221231", "213212", "223112", "312131",
    "311222", "321122", "321221", "312212", "322112", "322211", "212123", "212321",
    "232121", "111323", "131123", "131321", "112313", "132113", "132311", "211313",
    "231113", "231311", "112133", "112331", "132131", "113123", "113321", "133121",
    "313121", "211331", "231131", "213113", "213311", "213131", "311123", "311321",
    "331121", "312113", "312311", "332111", "314111", "221411", "431111", "111224",
    "111422", "121124", "121421", "141122", "141221", "112214", "112412", "122114",
    "122411", "142112", "142211", "241211", "221114", "413111", "241112", "134111",
    "111242", "121142", "121241", "114212", "124112", "124211", "411212", "421112",
    "421211", "212141", "214121", "412121", "111143", "111341", "131141", "114113",
    "114311", "411113", "411311", "113141", "114131", "311141", "411131", "211412",
    "211214", "211232", "2331112"
  ];

  /* 104 = Start B, 106 = Stop. Subset B covers ASCII 32-126, which is every
     character a tracking ID can contain; anything else returns null so the
     label renders nothing rather than bars that encode something else. */
  function barcodeBars(id) {
    var values = [];
    for (var i = 0; i < id.length; i++) {
      var code = id.charCodeAt(i);
      if (code < 32 || code > 126) return null;
      values.push(code - 32);
    }
    if (!values.length) return null;

    var sum = 104;
    for (var j = 0; j < values.length; j++) sum += values[j] * (j + 1);
    var symbols = [104].concat(values, [sum % 103, 106]);

    var x = 0;
    var rects = "";
    for (var s = 0; s < symbols.length; s++) {
      var widths = CODE128[symbols[s]];
      for (var w = 0; w < widths.length; w++) {
        var n = Number(widths.charAt(w));
        if (w % 2 === 0) rects += '<rect x="' + x + '" y="0" width="' + n + '" height="40"/>';
        x += n;
      }
    }
    return { rects: rects, modules: x };
  }

  /* Ten modules of quiet zone each side, which is the minimum Code 128 asks for
     and the reason a printed label cannot be trimmed flush to the bars. */
  function barcodeLabel(id) {
    var encoded = barcodeBars(id);
    if (!encoded) return "";

    var quiet = 10;
    return '<div class="barcode">' +
      '<svg class="barcode__svg" viewBox="0 0 ' + (encoded.modules + quiet * 2) + ' 40"' +
        ' preserveAspectRatio="none" shape-rendering="crispEdges"' +
        ' role="img" aria-label="Code 128 barcode for tracking ID ' + esc(id) + '">' +
        '<g transform="translate(' + quiet + ',0)" fill="#111">' + encoded.rects + "</g>" +
      "</svg>" +
      '<span class="barcode__text" aria-hidden="true">' + esc(id) + "</span>" +
    "</div>";
  }

`;

const BARCODE_CSS = `/* Real Code 128 bars, not a texture. The plate is deliberately white in both
   themes: a scanner needs dark bars against a light quiet zone, and the dark
   theme would otherwise paint pale bars on a dark surface and read as nothing. */
.barcode {
  flex: none;
  align-self: center;
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 7px 8px 5px;
  max-width: 100%;
  background: #fff;
  border: 1px solid var(--rule-strong);
  border-radius: 2px;
}

.barcode__svg {
  display: block;
  width: 314px;
  max-width: 100%;
  height: 44px;
}

.barcode__text {
  font-family: var(--font-mono);
  font-size: 9.5px;
  letter-spacing: 0.16em;
  text-align: center;
  color: #111;
}
`;

const REPLACEMENTS = [
  {
    name: "the CSS texture becomes a printed plate",
    find: `.barcode {
  flex: none;
  width: 54px;
  height: 26px;
  background: repeating-linear-gradient(
    to right,
    var(--rule-strong) 0 2px,
    transparent 2px 4px,
    var(--rule-strong) 4px 5px,
    transparent 5px 9px,
    var(--rule-strong) 9px 12px,
    transparent 12px 14px
  );
  opacity: 0.85;
}`,
    replace: BARCODE_CSS.trimEnd(),
  },

  {
    /* Inserted immediately before esc(), which barcodeLabel() calls. Function
       declarations hoist, so the order is incidental rather than load-bearing. */
    name: "the Code 128 encoder and its renderer",
    find: `  function esc(value) {`,
    replace: BARCODE_CODE + `  function esc(value) {`,
  },

  {
    name: "the tracking card draws the barcode for its own parcel",
    find: `          '<div class="barcode" aria-hidden="true"></div>' +`,
    replace: `          barcodeLabel(pkg.id) +`,
  },
];

/* ---------------------------------------------------------------------------
   Apply
--------------------------------------------------------------------------- */

let file = readFileSync(FILE, "utf8");

if (file.includes(MARKER)) {
  console.error("ALREADY PATCHED, nothing written:");
  console.error(`  ${MARKER} is already present in site/console.html`);
  console.error("  Replay from the pristine copy instead:");
  console.error("    cp site/console.html.orig site/console.html && node tools/patch-console.mjs");
  process.exit(1);
}

const failures = [];

for (const { name, find, replace } of REPLACEMENTS) {
  const count = file.split(find).length - 1;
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

/* The fake barcode must be gone and the real one must be wired in. A partial
   application that left the gradient behind would still look plausible. */
const LEFTOVERS = [
  [/repeating-linear-gradient\(\s*to right,\s*var\(--rule-strong\)/, "the striped texture survived"],
  [/<div class="barcode" aria-hidden="true"><\/div>/, "the decorative barcode div survived"],
];

const stillThere = LEFTOVERS.filter(([re]) => re.test(file)).map(([, label]) => label);
if (stillThere.length) {
  console.error("\nPATCH INCOMPLETE, nothing written:");
  for (const s of stillThere) console.error("  " + s);
  process.exit(1);
}

writeFileSync(FILE, file);
console.log(`\nsite/console.html patched (${file.length} chars).`);
console.log(`Barcode renderers: ${(file.match(/barcodeLabel\(/g) ?? []).length}`);
