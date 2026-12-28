// Two-player room protocol, shared by the browser and the Vercel function.
// Pure: no clock, randomness or I/O, and only erased type imports, so the
// function never loads the game engine. A room stores the players' decisions;
// both browsers replay them through the deterministic engine.

import type { ItemRollAdjustment, PreRollItemCommand } from "../../types/network";

export const PROTOCOL_VERSION = 1;
export const GOAL_OPTIONS = [10, 20, 30] as const;
export const MATCH_MODES = ["together", "race"] as const;
export const MAX_NAME_LENGTH = 10;
export const MIN_PASSPHRASE_LENGTH = 4;
export const MAX_PASSPHRASE_LENGTH = 40;
/** Far above any real game (the 90th percentile is under 150 turns); bounds the stored room. */
export const MAX_LOG_ENTRIES = 4000;
/** A seat not seen for this long shows as disconnected and may be freed by the other player. */
export const ABSENT_AFTER_MS = 30_000;
/** Freeing a seat hands the running game to another device, so it needs a longer absence. */
export const RELEASE_AFTER_MS = 60_000;

export type MatchGoal = (typeof GOAL_OPTIONS)[number];
export type MatchMode = (typeof MATCH_MODES)[number];
export type SeatIndex = 0 | 1;

export interface MatchSettings {
  readonly mode: MatchMode;
  readonly goal: MatchGoal;
}

export const DEFAULT_SETTINGS: MatchSettings = { mode: "together", goal: 30 };

/** One decision of one player; everything else follows from the seed. */
export type Decision =
  | { readonly k: "roll"; readonly item: PreRollItemCommand | null }
  | { readonly k: "adjust"; readonly adjustment: ItemRollAdjustment | null }
  | { readonly k: "discard"; readonly instanceId: string };

/** Entries are totally ordered by the server, which settles photo finishes. */
export interface LogEntry {
  readonly seat: SeatIndex;
  readonly d: Decision;
}

export interface Seat {
  readonly name: string;
  readonly ready: boolean;
  /** Freed for another device: the next person to join continues this seat's game. */
  readonly vacant: boolean;
}

export interface RoomState {
  readonly status: "lobby" | "playing";
  /** Rules and railway data both browsers must share for replays to agree. */
  readonly rules: string;
  readonly settings: MatchSettings;
  readonly seats: readonly [Seat | null, Seat | null];
  /** Counts games in this room; stale actions name an older round and are ignored. */
  readonly round: number;
  readonly seed: string;
  readonly log: readonly LogEntry[];
}

export type RoomError =
  | "bad-request"
  | "full"
  /** The room expired, or this device no longer holds a seat in it. */
  | "not-member"
  | "opponent-present"
  | "busy"
  | "not-configured";

export type RoomAction =
  | { readonly op: "settings"; readonly round: number; readonly settings: MatchSettings }
  | { readonly op: "ready"; readonly round: number; readonly ready: boolean }
  /** `index` is how many decisions this seat already has: a repeated request never plays twice. */
  | { readonly op: "decide"; readonly round: number; readonly index: number; readonly d: Decision }
  | { readonly op: "lobby"; readonly round: number }
  | { readonly op: "release" }
  | { readonly op: "leave" };

export type RoomRequest =
  | { readonly op: "join"; readonly passphrase: string; readonly token: string; readonly name: string; readonly rules: string }
  | { readonly op: "poll"; readonly room: string; readonly token: string; readonly since: number }
  | { readonly op: "act"; readonly room: string; readonly token: string; readonly action: RoomAction };

export interface RoomSnapshot {
  readonly ok: true;
  readonly room: string;
  readonly seat: SeatIndex;
  readonly version: number;
  /** Whether the other seat was heard from recently. */
  readonly opponentOnline: boolean;
  readonly opponentReleasable: boolean;
  /** Omitted when it is unchanged since the polled version. */
  readonly state?: RoomState;
}

export type RoomResponse = RoomSnapshot | { readonly ok: false; readonly error: RoomError };

export function otherSeat(seat: SeatIndex): SeatIndex {
  return seat === 0 ? 1 : 0;
}

/** Phones capitalise and widen what is typed, so both spellings must open the same room. */
export function normalizePassphrase(value: string): string {
  return value.normalize("NFKC").trim().replace(/\s+/g, " ").toLowerCase();
}

export function isPassphraseLengthValid(normalized: string): boolean {
  const { length } = [...normalized];
  return length >= MIN_PASSPHRASE_LENGTH && length <= MAX_PASSPHRASE_LENGTH;
}

export function normalizeName(value: string): string {
  return [...value.normalize("NFKC").replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2060-\u206f]/g, "").trim()]
    .slice(0, MAX_NAME_LENGTH).join("");
}

function withSeat(state: RoomState, seat: SeatIndex, next: Seat | null): RoomState {
  return { ...state, seats: seat === 0 ? [next, state.seats[1]] : [state.seats[0], next] };
}

function unready(state: RoomState): RoomState {
  const clear = (seat: Seat | null): Seat | null => (seat ? { ...seat, ready: false } : null);
  return { ...state, seats: [clear(state.seats[0]), clear(state.seats[1])] };
}

function toLobby(state: RoomState): RoomState {
  return unready({ ...state, status: "lobby", seed: "", log: [] });
}

export function createRoom(rules: string): RoomState {
  return { status: "lobby", rules, settings: DEFAULT_SETTINGS, seats: [null, null], round: 0, seed: "", log: [] };
}

/** `heldSeat` is the seat this device already owns; null for a newcomer. Null result: the room is full. */
export function joinRoom(
  state: RoomState, heldSeat: SeatIndex | null, name: string, rules: string,
): { state: RoomState; seat: SeatIndex } | null {
  const open = ([0, 1] as const).find((index) => state.seats[index] === null || state.seats[index].vacant);
  const seat = heldSeat ?? open;
  if (seat === undefined) return null;
  const previous = state.seats[seat];
  // A redeploy changed the rules or the data, or the seat's player quit: that game cannot go on.
  const replayable = state.rules === rules && (previous !== null || state.status === "lobby");
  const base = replayable ? state : { ...toLobby(state), rules };
  const ready = replayable && heldSeat !== null && (previous?.ready ?? false);
  return { seat, state: withSeat(base, seat, { name, ready, vacant: false }) };
}

/** Apply one member action. The same object back means there is nothing to store. */
export function applyAction(
  state: RoomState, seat: SeatIndex, action: RoomAction, context: { readonly seed: string; readonly opponentAbsent: boolean },
): RoomState | RoomError {
  const own = state.seats[seat];
  if (!own || own.vacant) return "not-member";
  switch (action.op) {
    case "settings":
      if (state.status !== "lobby" || action.round !== state.round) return state;
      return unready({ ...state, settings: action.settings });
    case "ready": {
      if (action.round !== state.round || own.ready === action.ready) return state;
      const next = withSeat(state, seat, { ...own, ready: action.ready });
      const everyoneReady = next.seats.every((entry) => entry !== null && !entry.vacant && entry.ready);
      if (!everyoneReady) return next;
      return unready({ ...next, status: "playing", round: state.round + 1, seed: context.seed, log: [] });
    }
    case "decide": {
      if (state.status !== "playing" || action.round !== state.round || state.log.length >= MAX_LOG_ENTRIES) return state;
      const count = state.log.filter((entry) => entry.seat === seat).length;
      if (action.index !== count) return state;
      return { ...state, log: [...state.log, { seat, d: action.d }] };
    }
    case "lobby":
      return state.status === "playing" && action.round === state.round ? toLobby(state) : state;
    case "release": {
      const other = otherSeat(seat);
      const target = state.seats[other];
      if (!target || target.vacant) return state;
      if (!context.opponentAbsent) return "opponent-present";
      return withSeat(state, other, { ...target, ready: false, vacant: true });
    }
    case "leave":
      // The log stays, so the remaining player keeps the result on screen.
      return withSeat(unready(state), seat, null);
  }
}

// ---- Untrusted request parsing (server) -----------------------------------

type Raw = Record<string, unknown>;

function asObject(value: unknown): Raw | null {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Raw : null;
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isItemId(value: unknown): value is string {
  return typeof value === "string" && /^item-[1-9]\d{0,5}$/.test(value);
}

function parseItem(value: unknown): PreRollItemCommand | null | undefined {
  if (value === null) return null;
  const raw = asObject(value);
  if (!raw || !isItemId(raw.instanceId)) return undefined;
  const { instanceId } = raw;
  switch (raw.kind) {
    case "double": case "rapid": case "deadhead":
      return { kind: raw.kind, instanceId };
    case "route-ticket":
      return typeof raw.serviceId === "string" && raw.serviceId.length > 0 && raw.serviceId.length <= 100
        ? { kind: "route-ticket", instanceId, serviceId: raw.serviceId } : undefined;
    case "direction-ticket":
      return raw.direction === 1 || raw.direction === -1
        ? { kind: "direction-ticket", instanceId, direction: raw.direction } : undefined;
    default:
      return undefined;
  }
}

/** Shapes only; whether a move is legal is decided by the replay, identically in both browsers. */
export function parseDecision(value: unknown): Decision | null {
  const raw = asObject(value);
  if (!raw) return null;
  if (raw.k === "roll") {
    const item = parseItem(raw.item);
    return item === undefined ? null : { k: "roll", item };
  }
  if (raw.k === "discard") return isItemId(raw.instanceId) ? { k: "discard", instanceId: raw.instanceId } : null;
  if (raw.k !== "adjust") return null;
  if (raw.adjustment === null) return { k: "adjust", adjustment: null };
  const adjustment = asObject(raw.adjustment);
  const delta = adjustment?.delta;
  if (!adjustment || !isItemId(adjustment.instanceId)) return null;
  if (delta !== -3 && delta !== -2 && delta !== -1 && delta !== 1 && delta !== 2 && delta !== 3) return null;
  return { k: "adjust", adjustment: { instanceId: adjustment.instanceId, delta } };
}

function parseAction(value: unknown): RoomAction | null {
  const raw = asObject(value);
  if (!raw) return null;
  if (raw.op === "release" || raw.op === "leave") return { op: raw.op };
  if (!isCount(raw.round)) return null;
  const { round } = raw;
  switch (raw.op) {
    case "lobby":
      return { op: "lobby", round };
    case "ready":
      return typeof raw.ready === "boolean" ? { op: "ready", round, ready: raw.ready } : null;
    case "settings": {
      const settings = asObject(raw.settings);
      const mode = MATCH_MODES.find((entry) => entry === settings?.mode);
      const goal = GOAL_OPTIONS.find((entry) => entry === settings?.goal);
      return mode && goal ? { op: "settings", round, settings: { mode, goal } } : null;
    }
    case "decide": {
      const d = parseDecision(raw.d);
      return d && isCount(raw.index) ? { op: "decide", round, index: raw.index, d } : null;
    }
    default:
      return null;
  }
}

export function parseRequest(value: unknown): RoomRequest | null {
  const raw = asObject(value);
  if (!raw || typeof raw.token !== "string" || !/^[0-9a-f]{32}$/.test(raw.token)) return null;
  const { token } = raw;
  if (raw.op === "join") {
    if (typeof raw.passphrase !== "string" || typeof raw.name !== "string" || typeof raw.rules !== "string") return null;
    const passphrase = normalizePassphrase(raw.passphrase);
    const name = normalizeName(raw.name);
    if (!isPassphraseLengthValid(passphrase) || name.length === 0 || raw.rules.length === 0 || raw.rules.length > 200) return null;
    return { op: "join", passphrase, token, name, rules: raw.rules };
  }
  if (typeof raw.room !== "string" || !/^[0-9a-f]{64}$/.test(raw.room)) return null;
  if (raw.op === "poll") return isCount(raw.since) ? { op: "poll", room: raw.room, token, since: raw.since } : null;
  if (raw.op !== "act") return null;
  const action = parseAction(raw.action);
  return action ? { op: "act", room: raw.room, token, action } : null;
}
