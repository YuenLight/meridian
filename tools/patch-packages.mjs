/* Gives the administrator a Parcels module: the one place an account can
   correct a record rather than only move it along the dock workflow.

   Before this, the administrator's modules were Users, Permissions and Audit -
   every one of them about accounts - and a parcel could be created and moved but
   never corrected. A typo in a consignee name was permanent, and a parcel could
   not be removed at all.

   Design follows what the console already does, because the constraints are the
   same: edits are an expanded row rather than a dialog (this console opens no
   dialogs anywhere), Delete asks twice through the button itself, and every
   write adopts the state the server returns.

   Run it after patch-console.mjs and patch-barcode.mjs, then rebuild:

     cp site/console.html.orig site/console.html
     node tools/patch-console.mjs
     node tools/patch-barcode.mjs
     node tools/patch-packages.mjs
     node build-single.mjs

   Usage: node tools/patch-packages.mjs */

import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FILE = fileURLToPath(new URL("../site/console.html", import.meta.url));
const MARKER = "function viewParcels(";

/* ---------------------------------------------------------------------------
   The view and the actions
--------------------------------------------------------------------------- */

const PARCELS_CODE = `  /* ======================================================================
     Administrator: parcels

     The record itself, not the workflow. Warehouse moves a parcel along; this
     corrects what the record says. Every action here has a server route that
     re-validates and writes an audit line, so the screen is a view of those
     rules rather than a second copy of them.
     ====================================================================== */

  var PARCEL_STATUSES = ["received", "stored", "loaded", "departed", "out", "delivered"];

  function viewParcels() {
    var rows = "";
    for (var i = 0; i < state.packages.length; i++) {
      var p = state.packages[i];
      rows += "<tr>" +
        '<td class="id">' + esc(p.id) + "</td>" +
        "<td>" + esc(p.consignee) + "</td>" +
        '<td class="id">' + esc(p.email) + "</td>" +
        "<td>" + esc(p.destination) + "</td>" +
        '<td class="num">' + p.pieces + "</td>" +
        '<td class="num">' + kg(p.weight) + "</td>" +
        "<td>" + handlingTag(p.handling) + "</td>" +
        "<td>" + chip(p.status) + "</td>" +
        '<td><div class="actions">' +
          '<button class="btn btn--ghost btn--sm" type="button" data-edit="' + esc(p.id) + '">' +
            (editingPackage === p.id ? "Close" : "Edit") + "</button>" +
          '<button class="btn btn--ghost btn--sm" type="button" data-delete-parcel="' + esc(p.id) + '">' +
            (pendingParcelDelete === p.id ? "Confirm delete" : "Delete") + "</button>" +
        "</div></td>" +
      "</tr>";

      if (editingPackage === p.id) {
        /* The cell carries the colspan only. Putting the grid class on the <td>
           would take it out of table layout and collapse it to min-content. */
        rows += '<tr><td class="parcel-cell" colspan="9">' + parcelEditor(p) + "</td></tr>";
      }
    }

    return head("Parcels",
        "Every parcel on the system. The dock registers and moves them; this screen corrects " +
        "what the record says, re-keys a tracking ID, sets a status directly, and removes " +
        "checkpoints that were entered in error.") +
      statusHtml() +
      '<div class="figures">' +
        figure("Parcels", num(state.packages.length)) +
        figure("In stock", num(state.packages.filter(function (p) { return IN_STOCK.indexOf(p.status) > -1; }).length)) +
        figure("Customers", num(state.users.filter(function (u) { return u.role === "customer"; }).length)) +
        figure("Checkpoints", num(state.packages.reduce(function (n, p) { return n + p.history.length; }, 0))) +
      "</div>" +

      '<div class="panel"><div class="panel__head">' +
        '<h2 class="panel__title">Inventory</h2>' +
        '<span class="panel__note">Editing is in place: no dialog, and Save adopts what the server returns</span>' +
      "</div>" +
      '<div class="panel__body">' +
        (state.packages.length
          ? '<div class="scroll"><table class="table table--wide parcel-table">' +
              "<thead><tr><th>Tracking ID</th><th>Consignee</th><th>Customer</th><th>Destination</th>" +
              "<th>Pieces</th><th>Weight</th><th>Handling</th><th>Status</th><th>Actions</th></tr></thead>" +
              "<tbody>" + rows + "</tbody></table></div>"
          : '<p class="empty">No parcels on the system. The dock registers them at inbound.</p>') +
      "</div></div>";
  }

  /* One expanded row. The fields are the record's columns in the order the
     server validates them, so the screen and the error messages agree. */
  function parcelEditor(p) {
    var statusOptions = "";
    for (var i = 0; i < PARCEL_STATUSES.length; i++) {
      statusOptions += '<option value="' + PARCEL_STATUSES[i] + '"' +
        (p.status === PARCEL_STATUSES[i] ? " selected" : "") + ">" + PARCEL_STATUSES[i] + "</option>";
    }

    var steps = "";
    for (var s = 0; s < p.history.length; s++) {
      var step = p.history[s];
      steps += "<li>" +
        "<span>" + esc(step.label) + ' <span class="parcel-editor__note">' +
          esc(step.place) + " · " + stamp(step.at) + "</span></span>" +
        '<button class="btn btn--ghost btn--sm" type="button" data-remove-step="' + step.seq +
          '" data-id="' + esc(p.id) + '">Remove</button>' +
      "</li>";
    }

    return '<div class="parcel-editor">' +
      '<form class="form" id="parcel-form" novalidate>' +
        '<div class="form__row">' +
          editorField("consignee", "Consignee", p.consignee, "text") +
          editorField("email", "Customer email", p.email, "email") +
          editorField("destination", "Destination", p.destination, "text") +
        "</div>" +
        '<div class="form__row">' +
          editorField("pieces", "Pieces", p.pieces, "number", ' min="1" max="999" step="1"') +
          editorField("weight", "Weight, kg", p.weight, "number", ' min="0.1" max="2000" step="0.1"') +
          '<div class="field">' +
            '<label class="field__label" for="f-parcel-handling">Handling</label>' +
            '<select class="field__input" id="f-parcel-handling" name="handling">' +
              '<option value="Standard"' + (p.handling === "Standard" ? " selected" : "") + ">Standard</option>" +
              '<option value="Cold"' + (p.handling === "Cold" ? " selected" : "") + ">Cold</option>" +
              '<option value="Fragile"' + (p.handling === "Fragile" ? " selected" : "") + ">Fragile</option>" +
            "</select>" +
          "</div>" +
        "</div>" +
        '<div class="form__row">' +
          '<div class="field">' +
            '<label class="field__label" for="f-parcel-status">Status</label>' +
            '<select class="field__input" id="f-parcel-status" name="status">' + statusOptions + "</select>" +
            '<p class="parcel-editor__note">Set directly, a correction is written into the history it disagrees with.</p>' +
          "</div>" +
          '<div class="field">' +
            '<label class="field__label" for="f-parcel-tracking">Tracking ID</label>' +
            '<input class="field__input" id="f-parcel-tracking" name="tracking" type="text"' +
              ' value="' + esc(p.id) + '" spellcheck="false" autocomplete="off"' +
              ' aria-describedby="err-parcel-tracking">' +
            '<p class="field__error" id="err-parcel-tracking" role="alert"></p>' +
            '<p class="parcel-editor__note">Changing this re-keys the parcel and keeps its checkpoints. ' +
              "Any label already printed still shows the old code.</p>" +
          "</div>" +
        "</div>" +
        '<div class="actions">' +
          '<button class="btn" type="submit">Save changes</button>' +
          '<button class="btn btn--ghost" type="button" data-edit="' + esc(p.id) + '">Cancel</button>' +
        "</div>" +
      "</form>" +

      '<div class="parcel-editor__head">' +
        '<div>' +
          '<p class="frame__label">Label</p>' +
          '<p class="parcel-editor__note">The code on the box. A re-keyed parcel keeps this only until the next print.</p>' +
        "</div>" +
        '<div class="parcel-editor__barcode">' +
          (typeof barcodeLabel === "function" ? barcodeLabel(p.id) : "") +
        "</div>" +
      "</div>" +

      '<div class="parcel-editor__history">' +
        '<p class="frame__label">Checkpoints</p>' +
        (p.history.length
          ? '<ol class="parcel-editor__steps">' + steps + "</ol>"
          : '<p class="empty">This parcel has no checkpoints.</p>') +
        '<form class="form" id="checkpoint-form" novalidate>' +
          '<div class="form__row">' +
            '<div class="field">' +
              '<label class="field__label" for="f-step-label">Add a checkpoint</label>' +
              '<input class="field__input" id="f-step-label" name="label" type="text"' +
                ' placeholder="What happened" autocomplete="off" aria-describedby="err-step-label">' +
              '<p class="field__error" id="err-step-label" role="alert"></p>' +
            "</div>" +
            '<div class="field">' +
              '<label class="field__label" for="f-step-place">Where</label>' +
              '<input class="field__input" id="f-step-place" name="place" type="text"' +
                ' placeholder="Manual entry" autocomplete="off">' +
            "</div>" +
          "</div>" +
          '<div class="actions"><button class="btn btn--ghost btn--sm" type="submit">Add checkpoint</button></div>' +
        "</form>" +
      "</div>" +
    "</div>";
  }

  function editorField(name, label, value, type, extra) {
    return '<div class="field">' +
      '<label class="field__label" for="f-parcel-' + name + '">' + label + "</label>" +
      '<input class="field__input" id="f-parcel-' + name + '" name="' + name + '" type="' + type + '"' +
        (extra || "") + ' value="' + esc(String(value)) + '" aria-describedby="err-parcel-' + name + '">' +
      '<p class="field__error" id="err-parcel-' + name + '" role="alert"></p>' +
    "</div>";
  }

  /* Saving is three writes at most, in the only order that works: the re-key
     first, because the field edit and the status change address the ID it
     produces. Each call adopts the state the server returns, so a failure part
     way through still leaves the screen showing what actually happened. */
  async function saveParcel(form) {
    var id = editingPackage;
    var p = id ? findPackage(id) : null;
    if (!p) {
      editingPackage = null;
      setFlash("error", "That parcel is no longer in the list.");
      render();
      return;
    }

    var consignee = formValue(form, "consignee");
    var email = formValue(form, "email");
    var destination = formValue(form, "destination");
    var pieces = parseInt(formValue(form, "pieces"), 10);
    var weight = parseFloat(formValue(form, "weight"));
    var handling = formValue(form, "handling");
    var status = formValue(form, "status");
    var nextId = formValue(form, "tracking").toUpperCase();

    var ok = true;
    if (!consignee) { fieldError("parcel-consignee", "Enter the name on the waybill."); ok = false; }
    if (!email) { fieldError("parcel-email", "Enter the customer email."); ok = false; }
    else if (!EMAIL.test(email)) { fieldError("parcel-email", "That does not look like an email address."); ok = false; }
    if (!destination) { fieldError("parcel-destination", "Enter the destination."); ok = false; }
    if (isNaN(pieces) || pieces < 1 || pieces > 999) {
      fieldError("parcel-pieces", "Pieces must be a whole number from 1 to 999."); ok = false;
    }
    if (isNaN(weight) || weight <= 0 || weight > 2000) {
      fieldError("parcel-weight", "Weight must be between 0.1 and 2000 kg."); ok = false;
    }
    if (!TRACKING_ID.test(nextId)) {
      fieldError("parcel-tracking", "Tracking IDs are MF followed by 6 to 12 digits."); ok = false;
    }
    if (!ok) return;

    var originalId = id;
    if (nextId !== id) {
      try {
        await push("POST", "/packages/" + encodeURIComponent(id) + "/rekey", { id: nextId });
      } catch (err) {
        fieldError("parcel-tracking", err.message);
        return;
      }
      editingPackage = nextId;
      id = nextId;
    }

    /* A re-key is a change like any other, and the loudest one: a message that
       said "no field changes" after moving a parcel to a new identity would be
       actively misleading. */
    var changed = id !== originalId ? ["tracking ID"] : [];
    try {
      var result = await push("PATCH", "/packages/" + encodeURIComponent(id), {
        consignee: consignee, email: email, destination: destination,
        pieces: pieces, weight: weight, handling: handling,
      });
      changed = changed.concat(result.changed || []);
    } catch (err) {
      showStatus("error", err.message);
      render();
      return;
    }

    var current = findPackage(id);
    if (current && status && current.status !== status) {
      try {
        await push("POST", "/packages/" + encodeURIComponent(id) + "/status", { status: status });
      } catch (err) {
        showStatus("error", err.message);
        render();
        return;
      }
      changed = changed.concat(["status"]);
    }

    setFlash("ok", id + " saved" + (changed.length ? " (" + changed.join(", ") + ")" : " with no field changes") + ".");
    render();
  }

  async function deleteParcel(id) {
    pendingParcelDelete = null;
    try {
      await push("DELETE", "/packages/" + encodeURIComponent(id));
    } catch (err) {
      showStatus("error", err.message);
      render();
      return;
    }
    if (editingPackage === id) editingPackage = null;
    setFlash("ok", id + " was deleted, with its checkpoints.");
    render();
  }

  async function removeCheckpoint(id, seq) {
    try {
      await push("DELETE", "/packages/" + encodeURIComponent(id) + "/history/" + seq);
    } catch (err) {
      showStatus("error", err.message);
      render();
      return;
    }
    setFlash("info", "Checkpoint removed. The audit log keeps what it said.");
    render();
  }

  async function addCheckpoint(form) {
    var label = formValue(form, "label");
    var place = formValue(form, "place");
    if (!label) { fieldError("step-label", "Describe what happened."); return; }

    try {
      await push("POST", "/packages/" + encodeURIComponent(editingPackage) + "/history", {
        label: label, place: place,
      });
    } catch (err) {
      showStatus("error", err.message);
      render();
      return;
    }
    setFlash("ok", "Checkpoint added to " + editingPackage + ".");
    render();
  }

`;

/* ---------------------------------------------------------------------------
   Styling: an expanded row, not a dialog
--------------------------------------------------------------------------- */

const PARCELS_CSS = `/* ---------- the administrator's parcel editor ---------- */

/* Nine columns do not fit the work area at a laptop width, and a clipped action
   column is worse than a slightly tighter table. The .scroll wrapper still
   handles narrow windows.

   Two classes, not one: this block sits above the .table th rule in the
   stylesheet, so an equal-specificity rule would lose to it and change
   nothing. */
.table.parcel-table th,
.table.parcel-table td { padding-left: 9px; padding-right: 9px; }

.parcel-cell { padding: 0; }

.parcel-editor {
  display: grid;
  gap: 18px;
  padding: 18px 15px 20px;
  border-top: 1px dashed var(--rule-strong);
}

.parcel-editor__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 14px;
}

.parcel-editor__barcode { flex: none; max-width: 100%; }

.parcel-editor__history { display: grid; gap: 10px; }

.parcel-editor__steps {
  display: grid;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.parcel-editor__steps li {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 14px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--rule);
}

.parcel-editor__note {
  font-size: 12.5px;
  line-height: 1.45;
  color: var(--ink-soft);
}

`;

const REPLACEMENTS = [
  {
    name: "the admin rail gains a Parcels module",
    find: `    admin: [
      { key: "users", name: "Users" },`,
    replace: `    admin: [
      { key: "users", name: "Users" },
      { key: "packages", name: "Parcels" },`,
  },

  {
    name: "the view is dispatched",
    find: `      case "users": return viewUsers();`,
    replace: `      case "users": return viewUsers();
      case "packages": return viewParcels();`,
  },

  {
    name: "state for the editor and its pending delete",
    find: `  var pendingDelete = null;  // account whose Delete button is asking for a second click`,
    replace: `  var pendingDelete = null;  // account whose Delete button is asking for a second click
  var editingPackage = null;      // parcel whose editor row is expanded
  var pendingParcelDelete = null; // parcel whose Delete button is asking for a second click`,
  },

  {
    name: "the Parcels view, its editor and its actions",
    find: `  function viewAudit() {`,
    replace: PARCELS_CODE + `  function viewAudit() {`,
  },

  {
    name: "the editor row's styles",
    find: `/* ---------- figures ---------- */`,
    replace: PARCELS_CSS + `/* ---------- figures ---------- */`,
  },

  {
    name: "a pending parcel delete is cancelled by any other click",
    find: `    var confirming = el.closest("[data-delete]");
    if (!confirming || confirming.dataset.delete !== pendingDelete) pendingDelete = null;`,
    replace: `    var confirming = el.closest("[data-delete]");
    if (!confirming || confirming.dataset.delete !== pendingDelete) pendingDelete = null;

    var confirmingParcel = el.closest("[data-delete-parcel]");
    if (!confirmingParcel || confirmingParcel.dataset.deleteParcel !== pendingParcelDelete) {
      pendingParcelDelete = null;
    }`,
  },

  {
    name: "parcel actions are wired to the delegated click handler",
    find: `    var track = el.closest("[data-track]");`,
    replace: `    var editParcel = el.closest("[data-edit]");
    if (editParcel) {
      editingPackage = editingPackage === editParcel.dataset.edit ? null : editParcel.dataset.edit;
      pendingParcelDelete = null;
      render();
      return;
    }

    var removeStep = el.closest("[data-remove-step]");
    if (removeStep) { removeCheckpoint(removeStep.dataset.id, Number(removeStep.dataset.removeStep)); return; }

    var removeParcel = el.closest("[data-delete-parcel]");
    if (removeParcel) {
      var parcelId = removeParcel.dataset.deleteParcel;
      if (pendingParcelDelete !== parcelId) {
        pendingParcelDelete = parcelId;
        setFlash("info", "Click Delete again to remove " + parcelId + " and its checkpoints, " +
          "or do anything else to cancel. Nothing has been removed yet.");
        render();
        return;
      }
      deleteParcel(parcelId);
      return;
    }

    var track = el.closest("[data-track]");`,
  },

  {
    name: "the parcel and checkpoint forms are wired to the submit handler",
    find: `    if (which === "user-form") { addUser(form); return; }`,
    replace: `    if (which === "user-form") { addUser(form); return; }
    if (which === "parcel-form") { saveParcel(form); return; }
    if (which === "checkpoint-form") { addCheckpoint(form); return; }`,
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

/* The editor must not exist without the routes behind it, and the older user
   delete must still be intact - a duplicated [data-delete] branch is how this
   would silently break the account screen. */
const REQUIRED = [
  [/data-delete-parcel/, "the parcel Delete control"],
  [/data-edit/, "the Edit control"],
  [/id="parcel-form"/, "the parcel form"],
  [/id="checkpoint-form"/, "the checkpoint form"],
  [/function saveParcel\(/, "saveParcel"],
  [/function deleteParcel\(/, "deleteParcel"],
];
const missing = REQUIRED.filter(([re]) => !re.test(file)).map(([, label]) => label);
if (missing.length) {
  console.error("\nPATCH INCOMPLETE, nothing written:");
  for (const m of missing) console.error("  " + m);
  process.exit(1);
}

writeFileSync(FILE, file);
console.log(`\nsite/console.html patched (${file.length} chars).`);
console.log(`Parcel actions wired: ${(file.match(/data-delete-parcel/g) ?? []).length} reference(s)`);
