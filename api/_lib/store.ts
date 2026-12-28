import type { RoomState } from "../../src/features/versus/protocol.js";

/** What is kept per room. Device tokens are hashed and never sent to a browser. */
export interface StoredRoom {
  readonly version: number;
  /** Null when the caller already holds this version. */
  readonly state: RoomState | null;
  readonly tokenHashes: readonly [string, string];
  readonly lastSeen: readonly [number, number];
}

export interface RoomStore {
  read(id: string, knownVersion?: number): Promise<StoredRoom | null>;
  /** Compare-and-set; `expected` 0 creates the room. False when another request won. */
  write(
    id: string, expected: number, next: { version: number; state: RoomState; tokenHashes: readonly [string, string] },
  ): Promise<boolean>;
  /** Record that a seat is alive and keep the room from expiring. */
  touch(id: string, seat: 0 | 1, now: number): Promise<void>;
}

/** A game can be resumed for a week after either player last opened it. */
export const ROOM_TTL_SECONDS = 7 * 24 * 60 * 60;
