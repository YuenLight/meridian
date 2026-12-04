/* Password hashing and token primitives.
   Deliberately imports nothing from db.mjs so it can be used by the seeding
   path without creating a circular dependency.

   scrypt is used rather than argon2 because argon2 needs a native binding and
   Node's own scrypt is already in the standard library, so the project keeps
   its zero-dependency promise. Parameters follow the OWASP baseline shape:
   N=2^14, r=8, p=1, 32-byte key, 16-byte random salt per password. */

import { randomBytes, scrypt, timingSafeEqual, createHash } from "node:crypto";
import { promisify } from "node:util";

const scryptAsync = promisify(scrypt);

const N = 16384;
const R = 8;
const P = 1;
const KEY_LEN = 32;
const SALT_LEN = 16;
const MAX_MEM = 64 * 1024 * 1024;

/* Passwords are normalised the same way on hash and verify, so a password
   typed with a different Unicode composition still matches. */
function normalise(password) {
  return String(password).normalize("NFKC");
}

/* Stored form: scrypt$N$r$p$salt$key — self-describing, so the parameters can
   be raised later without invalidating existing rows. */
export async function hashPassword(password) {
  const salt = randomBytes(SALT_LEN);
  const key = await scryptAsync(normalise(password), salt, KEY_LEN, {
    N, r: R, p: P, maxmem: MAX_MEM,
  });
  return ["scrypt", N, R, P, salt.toString("base64"), key.toString("base64")].join("$");
}

export async function verifyPassword(password, stored) {
  if (typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 6 || parts[0] !== "scrypt") return false;

  const expected = Buffer.from(parts[5], "base64");
  if (expected.length === 0) return false;

  let actual;
  try {
    actual = await scryptAsync(normalise(password), Buffer.from(parts[4], "base64"), expected.length, {
      N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]), maxmem: MAX_MEM,
    });
  } catch {
    return false;
  }
  /* Lengths are equal by construction, but timingSafeEqual throws on a
     mismatch, so guard rather than let it escape as a 500. */
  if (actual.length !== expected.length) return false;
  return timingSafeEqual(actual, expected);
}

export function newToken() {
  return randomBytes(32).toString("base64url");
}

/* Only the fingerprint is stored, so a leaked database cannot be replayed as
   a login. sha256 is right here: the token is already 256 bits of entropy. */
export function tokenFingerprint(token) {
  return createHash("sha256").update(String(token)).digest("hex");
}
