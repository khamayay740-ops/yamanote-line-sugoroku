import { createHash, randomBytes } from "node:crypto";
import {
  ABSENT_AFTER_MS, applyAction, createRoom, joinRoom, otherSeat, parseRequest, RELEASE_AFTER_MS,
  type RoomRequest, type RoomResponse, type RoomState, type SeatIndex,
} from "../../src/features/versus/protocol.js";
import type { RoomStore, StoredRoom } from "./store.js";

const MAX_WRITE_ATTEMPTS = 6;
/** Presence is only this precise, which keeps an open page to a fraction of the free command quota. */
const TOUCH_INTERVAL_MS = 10_000;

export interface RoomServiceOptions {
  readonly now?: () => number;
  readonly newSeed?: () => string;
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

export function roomIdFor(passphrase: string): string {
  return sha256(`yamanote-sugoroku-versus:${passphrase}`);
}

function seatOf(room: StoredRoom, tokenHash: string): SeatIndex | null {
  const index = room.tokenHashes.indexOf(tokenHash);
  return index === 0 || index === 1 ? index : null;
}

/** The hashes to store: a freed or left seat must stop accepting its old device. */
function hashesFor(state: RoomState, hashes: readonly [string, string]): readonly [string, string] {
  const keep = (index: SeatIndex): string => {
    const seat = state.seats[index];
    return seat && !seat.vacant ? hashes[index] : "";
  };
  return [keep(0), keep(1)];
}

export function createRoomService(store: RoomStore, options: RoomServiceOptions = {}) {
  const now = options.now ?? Date.now;
  const newSeed = options.newSeed ?? (() => randomBytes(16).toString("hex"));

  const snapshot = (
    id: string, seat: SeatIndex, version: number, state: RoomState | null, lastSeen: StoredRoom["lastSeen"],
  ): RoomResponse => {
    const silence = now() - lastSeen[otherSeat(seat)];
    return {
      ok: true, room: id, seat, version,
      opponentOnline: silence < ABSENT_AFTER_MS,
      opponentReleasable: silence >= RELEASE_AFTER_MS,
      ...(state ? { state } : {}),
    };
  };

  const touchIfDue = async (id: string, seat: SeatIndex, room: Pick<StoredRoom, "lastSeen">): Promise<void> => {
    if (now() - room.lastSeen[seat] >= TOUCH_INTERVAL_MS) await store.touch(id, seat, now());
  };

  const join = async (request: Extract<RoomRequest, { op: "join" }>): Promise<RoomResponse> => {
    const id = roomIdFor(request.passphrase);
    const tokenHash = sha256(request.token);
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
      const room = await store.read(id);
      const joined = joinRoom(room?.state ?? createRoom(request.rules), room ? seatOf(room, tokenHash) : null,
        request.name, request.rules);
      if (!joined) return { ok: false, error: "full" };
      const { seat, state } = joined;
      const hashes = room?.tokenHashes ?? ["", ""];
      // Starting from the clock keeps versions rising even when an expired room is created again.
      const version = Math.max((room?.version ?? 0) + 1, now());
      const tokenHashes = hashesFor(state, seat === 0 ? [tokenHash, hashes[1]] : [hashes[0], tokenHash]);
      if (!await store.write(id, room?.version ?? 0, { version, state, tokenHashes })) continue;
      await store.touch(id, seat, now());
      return snapshot(id, seat, version, state, room?.lastSeen ?? [0, 0]);
    }
    return { ok: false, error: "busy" };
  };

  const poll = async ({ room: id, token, since }: Extract<RoomRequest, { op: "poll" }>): Promise<RoomResponse> => {
    const room = await store.read(id, since);
    const seat = room ? seatOf(room, sha256(token)) : null;
    if (!room || seat === null) return { ok: false, error: "not-member" };
    await touchIfDue(id, seat, room);
    return snapshot(id, seat, room.version, room.state, room.lastSeen);
  };

  const act = async ({ room: id, token, action }: Extract<RoomRequest, { op: "act" }>): Promise<RoomResponse> => {
    const tokenHash = sha256(token);
    for (let attempt = 0; attempt < MAX_WRITE_ATTEMPTS; attempt += 1) {
      const room = await store.read(id);
      const seat = room ? seatOf(room, tokenHash) : null;
      if (!room?.state || seat === null) return { ok: false, error: "not-member" };
      const next = applyAction(room.state, seat, action, {
        seed: newSeed(), opponentAbsent: now() - room.lastSeen[otherSeat(seat)] >= RELEASE_AFTER_MS,
      });
      if (typeof next === "string") return { ok: false, error: next };
      if (next === room.state) return snapshot(id, seat, room.version, room.state, room.lastSeen);
      const version = room.version + 1;
      if (!await store.write(id, room.version, { version, state: next, tokenHashes: hashesFor(next, room.tokenHashes) })) continue;
      if (action.op !== "leave") await touchIfDue(id, seat, room);
      return snapshot(id, seat, version, next, room.lastSeen);
    }
    return { ok: false, error: "busy" };
  };

  return {
    async handle(body: unknown): Promise<RoomResponse> {
      const request = parseRequest(body);
      if (!request) return { ok: false, error: "bad-request" };
      switch (request.op) {
        case "join": return join(request);
        case "poll": return poll(request);
        case "act": return act(request);
      }
    },
  };
}

export type RoomService = ReturnType<typeof createRoomService>;
