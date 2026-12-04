/* Database: schema, versioned migrations, seed, and the queries the API needs.

   Replaces the localStorage object the console used to keep. The shape the
   client receives is deliberately identical to the old `mf-state-v1` document
   (packages / users / permissions / audit / read) so the views need no changes;
   only where the data comes from has moved. */

import * as sqlite from "node:sqlite";

/* node:sqlite named its synchronous class DatabaseSync when it arrived in 22.5,
   and simply Database from 25 on. Importing the namespace and picking whichever
   is there is what lets this file run on either line: a named import that does
   not exist is a link-time error ("does not provide an export named ..."), so
   asking for both names is not an option. */
const Database = sqlite.Database ?? sqlite.DatabaseSync;
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { hashPassword } from "./auth.mjs";

/* Resolved through fileURLToPath rather than URL.pathname. pathname is
   percent-encoded, so a project folder with a space in it - "Meridian Project",
   or anything under a Downloads folder - would put the database in a directory
   literally named "Meridian%20Project" instead of the one the person is looking
   at. The old Windows-only drive-letter fixup went away with it. */
const DB_PATH = process.env.MERIDIAN_DB ?? fileURLToPath(new URL("../data/meridian.db", import.meta.url));

/* ---------------------------------------------------------------------------
   Schema, expressed as ordered migrations. Applied inside a transaction and
   recorded in PRAGMA user_version. Never edit a shipped migration: add another.
--------------------------------------------------------------------------- */
const MIGRATIONS = [
  {
    version: 1,
    sql: `
      CREATE TABLE users (
        id            TEXT PRIMARY KEY,
        name          TEXT NOT NULL,
        email         TEXT NOT NULL UNIQUE,
        role          TEXT NOT NULL CHECK (role IN ('customer','warehouse','admin')),
        active        INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0,1)),
        last_active   TEXT,
        password_hash TEXT NOT NULL
      ) STRICT;

      CREATE TABLE packages (
        id              TEXT PRIMARY KEY,
        consignee       TEXT NOT NULL,
        email           TEXT NOT NULL,
        destination     TEXT NOT NULL,
        destination_country TEXT DEFAULT '',
        destination_region TEXT DEFAULT '',
        destination_city TEXT DEFAULT '',
        destination_street1 TEXT DEFAULT '',
        destination_street2 TEXT DEFAULT '',
        destination_zip TEXT DEFAULT '',
        pieces          INTEGER NOT NULL CHECK (pieces BETWEEN 1 AND 999),
        weight          REAL NOT NULL CHECK (weight > 0 AND weight <= 2000),
        handling        TEXT NOT NULL,
        status          TEXT NOT NULL CHECK (status IN
                      ('received','stored','loaded','departed','out','delivered')),
        created_at      TEXT NOT NULL
      ) STRICT;

      CREATE INDEX packages_email_idx ON packages(email);

      CREATE TABLE package_history (
        package_id TEXT NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
        seq        INTEGER NOT NULL,
        at         TEXT NOT NULL,
        label      TEXT NOT NULL,
        place      TEXT NOT NULL,
        PRIMARY KEY (package_id, seq)
      ) STRICT;

      CREATE TABLE permissions (
        module  TEXT NOT NULL,
        role    TEXT NOT NULL,
        granted INTEGER NOT NULL CHECK (granted IN (0,1)),
        PRIMARY KEY (module, role)
      ) STRICT;

      CREATE TABLE audit (
        id     INTEGER PRIMARY KEY AUTOINCREMENT,
        at     TEXT NOT NULL,
        actor  TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL
      ) STRICT;

      CREATE TABLE notification_reads (
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        key     TEXT NOT NULL,
        at      TEXT NOT NULL,
        PRIMARY KEY (user_id, key)
      ) STRICT;

      CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      ) STRICT;

      CREATE INDEX sessions_user_idx ON sessions(user_id);
      CREATE INDEX sessions_expiry_idx ON sessions(expires_at);
    `,
  },
  {
    version: 2,
    sql: `
      ALTER TABLE users ADD COLUMN phone TEXT;
    `,
  },
  {
    version: 3,
    /* Added after the first release, so it has to cope with two starting
       points: a database created from version 1 (which already carries the
       destination columns) and one that predates them. Add only what the
       table is actually missing, or SQLite refuses the duplicate column. */
    sql: (db) => {
      const columns = new Set(
        db.prepare("PRAGMA table_info(packages)").all().map((column) => column.name)
      );
      const additions = [
        ["destination_country", "TEXT DEFAULT ''"],
        ["destination_region", "TEXT DEFAULT ''"],
        ["destination_city", "TEXT DEFAULT ''"],
        ["destination_street1", "TEXT DEFAULT ''"],
        ["destination_street2", "TEXT DEFAULT ''"],
        ["destination_zip", "TEXT DEFAULT ''"],
        ["phone", "TEXT DEFAULT ''"],
      ];
      for (const [name, type] of additions) {
        if (!columns.has(name)) {
          db.exec(`ALTER TABLE packages ADD COLUMN ${name} ${type}`);
        }
      }
    },
  },
];

export function openDatabase() {
  mkdirSync(dirname(DB_PATH), { recursive: true });
  const db = new Database(DB_PATH, { enableForeignKeyConstraints: true, timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL");
  migrate(db);
  return db;
}

function migrate(db) {
  let version = db.prepare("PRAGMA user_version").get().user_version;
  const newest = MIGRATIONS.at(-1).version;
  if (version > newest) {
    throw new Error(`Database schema is at version ${version}, newer than this build (${newest})`);
  }
  for (const migration of MIGRATIONS) {
    if (migration.version <= version) continue;
    if (migration.version !== version + 1) {
      throw new Error(`Missing migration after version ${version}`);
    }
    db.exec("BEGIN IMMEDIATE");
    try {
      if (typeof migration.sql === "function") migration.sql(db);
      else db.exec(migration.sql);
      db.exec(`PRAGMA user_version = ${migration.version}`);
      db.exec("COMMIT");
      version = migration.version;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
}

/* ---------------------------------------------------------------------------
   Seed: the same records the single-file demo carried in `seed()`, moved into
   real rows. Bcrypt-free, hashed at seed time, and only inserted when the
   users table is empty so a restart never duplicates or resets anything.
--------------------------------------------------------------------------- */

/* Documented demo credentials. Three match the note on the sign-in page; the
   remaining accounts share one password so multi-account behaviour can be
   tested. Change these before this runs anywhere real. */
const DEMO_PASSWORDS = {
  "nadia@example.com": "parcel2026",
  "marco@example.com": "parcel2026",
  "priya@example.com": "parcel2026",
  "sam@example.com": "parcel2026",
  "ops.dock@meridian.example": "dock4471",
  "night.dock@meridian.example": "parcel2026",
  "admin@meridian.example": "admin2026",
};

function hoursAgo(h) {
  return new Date(Date.now() - h * 3600000).toISOString();
}

const SEED_PACKAGES = [
  {
    id: "MF248117288", consignee: "Nadia Rahman", email: "nadia@example.com",
    destination: "Singapore", pieces: 3, weight: 7.8, handling: "Cold", status: "delivered",
    history: [
      [76, "Received at Kwai Chung T4", "Kwai Chung T4"],
      [64, "Left the terminal on run 09:30", "Kwai Chung T4"],
      [58, "Sorted at Tuen Mun sort hub", "Tuen Mun"],
      [41, "Out for delivery", "Singapore"],
      [37, "Delivered, signature captured", "Singapore"],
    ],
  },
  {
    id: "MF248117311", consignee: "Nadia Rahman", email: "nadia@example.com",
    destination: "Macau", pieces: 1, weight: 1.1, handling: "Fragile", status: "departed",
    history: [
      [28, "Received at Kwai Chung T4", "Kwai Chung T4"],
      [9, "Loaded onto run 09:30", "Kwai Chung T4"],
      [8, "Left the terminal on run 09:30", "Kwai Chung T4"],
      [5, "Sorted at Kowloon Bay depot", "Kowloon Bay"],
    ],
  },
  {
    id: "MF248117306", consignee: "Nadia Rahman", email: "nadia@example.com",
    destination: "Hong Kong", pieces: 2, weight: 4.2, handling: "Standard", status: "stored",
    history: [
      [51, "Received at Kwai Chung T4", "Kwai Chung T4"],
      [50, "Scanned into rack A12", "Kwai Chung T4"],
    ],
  },
  {
    id: "MF248117340", consignee: "Marco Lee", email: "marco@example.com",
    destination: "Taipei", pieces: 1, weight: 0.6, handling: "Standard", status: "stored",
    history: [
      [30, "Received at Kwai Chung T4", "Kwai Chung T4"],
      [29, "Scanned into rack B04", "Kwai Chung T4"],
    ],
  },
  {
    id: "MF248117352", consignee: "Priya Nair", email: "priya@example.com",
    destination: "Rotterdam", pieces: 4, weight: 12.4, handling: "Standard", status: "stored",
    history: [
      [31, "Received at Kwai Chung T4", "Kwai Chung T4"],
    ],
  },
];

const SEED_USERS = [
  { id: "u-1", name: "Nadia Rahman", email: "nadia@example.com",              role: "customer",  active: 1, lastActive: hoursAgo(2) },
  { id: "u-2", name: "Marco Lee",    email: "marco@example.com",              role: "customer",  active: 1, lastActive: hoursAgo(20) },
  { id: "u-3", name: "Priya Nair",   email: "priya@example.com",              role: "customer",  active: 1, lastActive: hoursAgo(30) },
  { id: "u-4", name: "Sam Okafor",   email: "sam@example.com",                role: "customer",  active: 0, lastActive: hoursAgo(720) },
  { id: "u-5", name: "Ops Dock",     email: "ops.dock@meridian.example",      role: "warehouse", active: 1, lastActive: hoursAgo(1) },
  { id: "u-6", name: "Night desk",   email: "night.dock@meridian.example",    role: "warehouse", active: 1, lastActive: hoursAgo(11) },
  { id: "u-7", name: "Ada Wong",     email: "admin@meridian.example",         role: "admin",     active: 1, lastActive: hoursAgo(1) },
];

const SEED_PERMISSIONS = [
  ["warehouse",     { warehouse: 1, customer: 0, admin: 1 }],
  ["tracking",      { warehouse: 1, customer: 1, admin: 1 }],
  ["notifications", { warehouse: 1, customer: 1, admin: 1 }],
  ["users",         { warehouse: 0, customer: 0, admin: 1 }],
];

const SEED_AUDIT = [
  [30, "Ada Wong", "Suspended account", "sam@example.com"],
  [12, "Ada Wong", "Granted permission", "Notifications for Customer"],
  [6,  "Ops Dock", "Registered inbound package", "MF248117352"],
];

export async function seedIfEmpty(db) {
  const { n } = db.prepare("SELECT COUNT(*) AS n FROM users").get();
  if (n > 0) return false;

  for (const user of SEED_USERS) {
    user.password_hash = await hashPassword(DEMO_PASSWORDS[user.email] ?? randomFallback());
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const insertUser = db.prepare(
      `INSERT INTO users (id, name, email, role, active, last_active, password_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    );
    for (const u of SEED_USERS) {
      insertUser.run(u.id, u.name, u.email, u.role, u.active, u.lastActive, u.password_hash);
    }

    const insertPkg = db.prepare(
      `INSERT INTO packages (id, consignee, email, destination, pieces, weight, handling, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertStep = db.prepare(
      "INSERT INTO package_history (package_id, seq, at, label, place) VALUES (?, ?, ?, ?, ?)"
    );
    for (const p of SEED_PACKAGES) {
      insertPkg.run(p.id, p.consignee, p.email, p.destination, p.pieces, p.weight,
                    p.handling, p.status, hoursAgo(p.history[0][0]));
      p.history.forEach(([h, label, place], i) => insertStep.run(p.id, i, hoursAgo(h), label, place));
    }

    const insertPerm = db.prepare(
      "INSERT INTO permissions (module, role, granted) VALUES (?, ?, ?)"
    );
    for (const [module, byRole] of SEED_PERMISSIONS) {
      for (const [role, granted] of Object.entries(byRole)) insertPerm.run(module, role, granted);
    }

    const insertAudit = db.prepare(
      "INSERT INTO audit (at, actor, action, target) VALUES (?, ?, ?, ?)"
    );
    for (const [h, actor, action, target] of SEED_AUDIT) insertAudit.run(hoursAgo(h), actor, action, target);

    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
  return true;
}

function randomFallback() {
  return Math.random().toString(36).slice(2) + Math.random().toString(36).slice(2);
}

/* ---------------------------------------------------------------------------
   Reads
--------------------------------------------------------------------------- */

const SELECT_PACKAGE =
  `SELECT id, consignee, email, destination, destination_country, destination_region,
          destination_city, destination_street1, destination_street2, destination_zip,
          phone, pieces, weight, handling, status, created_at
   FROM packages`;

function hydrate(db, rows) {
  if (rows.length === 0) return [];
  /* seq travels with each checkpoint because an administrator can remove a
     single one, and its position in the list is not a safe identifier: a
     concurrent append would shift it. It is additive to the shape the client
     already rendered, which ignores fields it does not use. */
  const steps = db.prepare(
    "SELECT package_id, seq, at, label, place FROM package_history ORDER BY package_id, seq"
  ).all();
  const byId = new Map(rows.map((r) => [r.id, []]));
  for (const s of steps) {
    const list = byId.get(s.package_id);
    if (list) list.push({ seq: s.seq, at: s.at, label: s.label, place: s.place });
  }
  return rows.map((r) => ({
    id: r.id, consignee: r.consignee, email: r.email, destination: r.destination,
    destinationCountry: r.destination_country ?? "",
    destinationRegion: r.destination_region ?? "",
    destinationCity: r.destination_city ?? "",
    destinationStreet1: r.destination_street1 ?? "",
    destinationStreet2: r.destination_street2 ?? "",
    destinationZip: r.destination_zip ?? "",
    phone: r.phone ?? "",
    pieces: r.pieces, weight: r.weight, handling: r.handling, status: r.status,
    history: byId.get(r.id) ?? [],
  }));
}

export function packagesForEmail(db, email) {
  return hydrate(db, db.prepare(`${SELECT_PACKAGE} WHERE email = ? ORDER BY id`).all(email));
}

export function allPackages(db) {
  return hydrate(db, db.prepare(`${SELECT_PACKAGE} ORDER BY id`).all());
}

export function findPackage(db, id) {
  return hydrate(db, db.prepare(`${SELECT_PACKAGE} WHERE id = ?`).all(id))[0] ?? null;
}

export function users(db) {
  return db.prepare(
    "SELECT id, name, email, role, active, last_active FROM users ORDER BY id"
  ).all().map((u) => ({
    id: u.id, name: u.name, email: u.email, role: u.role,
    active: u.active === 1, lastActive: u.last_active,
  }));
}

export function userByEmail(db, email) {
  return db.prepare("SELECT * FROM users WHERE email = ?").get(String(email).toLowerCase()) ?? null;
}

export function userById(db, id) {
  return db.prepare("SELECT * FROM users WHERE id = ?").get(id) ?? null;
}

export function permissions(db) {
  const out = {};
  for (const row of db.prepare("SELECT module, role, granted FROM permissions").all()) {
    (out[row.module] ??= {})[row.role] = row.granted === 1;
  }
  return out;
}

/* `id` travels with each row so the Audit log screen can name a case, e.g.
   CASE-000042. Autoincrement is enough for a reference number: it is unique,
   stable and never reused, which is all a follow-up needs. */
export function auditLog(db, limit = 200) {
  return db.prepare(
    "SELECT id, at, actor, action, target FROM audit ORDER BY id DESC LIMIT ?"
  ).all(limit);
}

export function readsForUser(db, userId) {
  return db.prepare("SELECT key FROM notification_reads WHERE user_id = ? ORDER BY at").all(userId)
    .map((r) => r.key);
}

/* The whole state the console expects, scoped to what the caller may see.
   The privacy boundary that matters is the customer one: a customer receives
   only their own parcels, so the tracking screen can never leak another
   consignee even if the client-side filter were removed. */
export function stateFor(db, user) {
  if (user.role === "customer") {
    return {
      packages: packagesForEmail(db, user.email),
      users: [user].map((u) => ({
        id: u.id, name: u.name, email: u.email, role: u.role,
        active: u.active === 1, lastActive: u.last_active,
      })),
      permissions: {},
      audit: [],
      read: readsForUser(db, user.id),
    };
  }
  return {
    packages: allPackages(db),
    users: users(db),
    permissions: permissions(db),
    audit: auditLog(db),
    read: [],
  };
}

/* ---------------------------------------------------------------------------
   Writes. Each returns nothing; the route re-reads and returns fresh state so
   the client never has to merge.
--------------------------------------------------------------------------- */

export function appendHistory(db, packageId, label, place, at = new Date().toISOString()) {
  const { n } = db.prepare(
    "SELECT COALESCE(MAX(seq), -1) + 1 AS n FROM package_history WHERE package_id = ?"
  ).get(packageId);
  db.prepare(
    "INSERT INTO package_history (package_id, seq, at, label, place) VALUES (?, ?, ?, ?, ?)"
  ).run(packageId, n, at, label, place);
  return at;
}

export function logAudit(db, actor, action, target) {
  db.prepare("INSERT INTO audit (at, actor, action, target) VALUES (?, ?, ?, ?)")
    .run(new Date().toISOString(), actor, action, target);
}

/* ---------------------------------------------------------------------------
   Administrator edits to a parcel

   These are the writes that let an administrator correct a record rather than
   only move it along the dock workflow. They are statements only: the caller
   owns the transaction, exactly as it does for registration and departure, so a
   failed step cannot leave a parcel half-edited.
--------------------------------------------------------------------------- */

export function updatePackage(db, id, fields) {
  db.prepare(
    `UPDATE packages
        SET consignee = ?, email = ?, destination = ?, destination_country = ?, destination_region = ?,
            destination_city = ?, destination_street1 = ?, destination_street2 = ?, destination_zip = ?,
            phone = ?, pieces = ?, weight = ?, handling = ?
      WHERE id = ?`
  ).run(fields.consignee, fields.email, fields.destination, fields.destinationCountry,
        fields.destinationRegion, fields.destinationCity, fields.destinationStreet1,
        fields.destinationStreet2, fields.destinationZip, fields.phone, fields.pieces,
        fields.weight, fields.handling, id);
}

/* The checkpoints go with it through ON DELETE CASCADE. The count is returned so
   the audit line can say how much evidence went with the record - the same
   courtesy the account delete pays to the parcels it leaves behind. */
export function deletePackage(db, id) {
  const history = db.prepare("SELECT count(*) AS n FROM package_history WHERE package_id = ?").get(id).n;
  db.prepare("DELETE FROM packages WHERE id = ?").run(id);
  return { history };
}

/* Re-keying cannot be an UPDATE of the primary key. package_history references
   packages(id) with ON DELETE CASCADE and no ON UPDATE, so moving the key would
   either orphan the checkpoints or trip a foreign key mid-transaction depending
   on statement order. Instead the row is inserted under the new id, the
   checkpoints are copied across, and the old row is deleted - all inside the
   caller's transaction, so inventory never shows both or neither. */
export function rekeyPackage(db, from, to) {
  const row = db.prepare(
    `SELECT consignee, email, destination, destination_country, destination_region, destination_city,
         destination_street1, destination_street2, destination_zip, phone, pieces, weight, handling, status, created_at
       FROM packages WHERE id = ?`
  ).get(from);

  db.prepare(
    `INSERT INTO packages (id, consignee, email, destination, destination_country, destination_region,
         destination_city, destination_street1, destination_street2, destination_zip, phone, pieces, weight, handling, status, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).run(to, row.consignee, row.email, row.destination, row.destination_country, row.destination_region,
        row.destination_city, row.destination_street1, row.destination_street2, row.destination_zip,
        row.phone, row.pieces, row.weight, row.handling, row.status, row.created_at);

  db.prepare(
    `INSERT INTO package_history (package_id, seq, at, label, place)
     SELECT ?, seq, at, label, place FROM package_history WHERE package_id = ?`
  ).run(to, from);

  db.prepare("DELETE FROM packages WHERE id = ?").run(from);
  return { history: db.prepare("SELECT count(*) AS n FROM package_history WHERE package_id = ?").get(to).n };
}

export function setPackageStatus(db, id, status) {
  db.prepare("UPDATE packages SET status = ? WHERE id = ?").run(status, id);
}

export function deleteHistoryEntry(db, packageId, seq) {
  const row = db.prepare(
    "SELECT at, label, place FROM package_history WHERE package_id = ? AND seq = ?"
  ).get(packageId, seq);
  if (!row) return null;
  db.prepare("DELETE FROM package_history WHERE package_id = ? AND seq = ?").run(packageId, seq);
  return row;
}

export function touchUser(db, userId) {
  db.prepare("UPDATE users SET last_active = ? WHERE id = ?")
    .run(new Date().toISOString(), userId);
}

export function nextTrackingId(db) {
  const base = 248117353;
  let candidate;
  do {
    candidate = "MF" + (base + Math.floor(Math.random() * 900));
  } while (db.prepare("SELECT 1 FROM packages WHERE id = ?").get(candidate));
  return candidate;
}

export { DB_PATH, hoursAgo };
