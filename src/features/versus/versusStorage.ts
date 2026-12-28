// What this device remembers about online games. Separate keys from the solo
// save, settings and records, which this feature never reads or writes.
import { generateSeed } from "../game/seed";
import type { StorageLike } from "../game/store/persistence";
import { MAX_PASSPHRASE_LENGTH } from "./protocol";

export const VERSUS_DEVICE_KEY = "yamanote-line-sugoroku:versus:device:v1";
export const VERSUS_ROOM_KEY = "yamanote-line-sugoroku:versus:room:v1";
const INVITE_PREFIX = "#versus=";

export interface VersusMembership {
  readonly passphrase: string;
  readonly name: string;
  /** On the match screen: a reload goes straight back in. */
  readonly active: boolean;
}

function read(storage: StorageLike | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function write(storage: StorageLike | null, key: string, value: string | null): void {
  try {
    if (value === null) storage?.removeItem(key);
    else storage?.setItem(key, value);
  } catch {
    // The game goes on; only returning after a reload is lost.
  }
}

let sessionToken: string | null = null;

/** This device's seat key. One per browser, so two tabs share a seat instead of filling the room. */
export function deviceToken(storage: StorageLike | null): string {
  const stored = read(storage, VERSUS_DEVICE_KEY);
  if (stored && /^[0-9a-f]{32}$/.test(stored)) return stored;
  sessionToken ??= generateSeed();
  write(storage, VERSUS_DEVICE_KEY, sessionToken);
  return sessionToken;
}

export function readMembership(storage: StorageLike | null): VersusMembership | null {
  try {
    const raw = JSON.parse(read(storage, VERSUS_ROOM_KEY) ?? "null") as Partial<VersusMembership> | null;
    if (typeof raw?.passphrase !== "string" || typeof raw.name !== "string") return null;
    return { passphrase: raw.passphrase, name: raw.name, active: raw.active === true };
  } catch {
    return null;
  }
}

export function writeMembership(storage: StorageLike | null, membership: VersusMembership | null): void {
  write(storage, VERSUS_ROOM_KEY, membership ? JSON.stringify(membership) : null);
}

/** The passphrase sits after `#`, which browsers never send to a server or its access log. */
export function inviteUrl(origin: string, passphrase: string): string {
  return `${origin}/${INVITE_PREFIX}${encodeURIComponent(passphrase)}`;
}

export function passphraseFromHash(hash: string): string | null {
  if (!hash.startsWith(INVITE_PREFIX)) return null;
  try {
    const value = decodeURIComponent(hash.slice(INVITE_PREFIX.length)).trim();
    return value.length > 0 && value.length <= MAX_PASSPHRASE_LENGTH ? value : null;
  } catch {
    return null;
  }
}
