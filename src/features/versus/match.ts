// Replays a room's decisions through the single-player engine. Pure and
// deterministic: both browsers derive the same match from the same log, and an
// illegal entry is skipped identically by both. The engine itself is unchanged.

import type { GameConfig, ItemGameState, ItemTurnRecord } from "../../types/network";
import {
  beginItemTurn, createItemGame, finishItemTurn, type ItemTurnEvent, type ItemTurnResult, type RailwayNetwork,
  resolveItemDiscard, targetSegmentIds,
} from "../game/engine";
import { adjustmentOptions } from "../game/itemSession";
import type { Decision, LogEntry, MatchSettings, RoomState, SeatIndex } from "./protocol";

/** The movement of one turn; a pending discard still belongs to it. */
export interface MovedTurn {
  readonly turn: number;
  readonly before: ItemGameState;
  /** Position on arrival, inventory included. */
  readonly after: ItemGameState;
  readonly record: ItemTurnRecord;
  readonly events: readonly ItemTurnEvent[];
}

export interface PlayerMatch {
  /** Everything this player decided, including parts the other may not see yet. */
  readonly game: ItemGameState;
  readonly moved: MovedTurn | null;
  /** Decisions in the log, legal or not: the server's index for the next one. */
  readonly decisions: number;
  readonly cleared: boolean;
}

export interface MatchResult {
  readonly ranks: readonly [1 | 2, 1 | 2];
  readonly winner: SeatIndex | null;
}

export interface Match {
  readonly round: number;
  readonly seed: string;
  readonly settings: MatchSettings;
  readonly consumed: number;
  readonly players: readonly [PlayerMatch, PlayerMatch];
  readonly result: MatchResult | null;
}

export interface MatchRules {
  readonly config: GameConfig;
  readonly network: RailwayNetwork;
  readonly requiredIds: ReadonlySet<string>;
}

export function createMatchRules(config: GameConfig, network: RailwayNetwork): MatchRules {
  return { config, network, requiredIds: new Set(targetSegmentIds(config, network)) };
}

/** Changes whenever replays could disagree, so mismatched browsers never share a game. */
export function rulesKey({ config, network }: MatchRules, protocolVersion: number): string {
  return `${protocolVersion}/${config.rulesetVersion}/${network.dataVersion}`;
}

export function completedCount(completedSegmentIds: readonly string[], requiredIds: ReadonlySet<string>): number {
  return completedSegmentIds.reduce((count, id) => count + (requiredIds.has(id) ? 1 : 0), 0);
}

/**
 * All 30 segments keep the single-player goal (arrive back at the start). A
 * shorter goal is met on arrival by covering that many different segments.
 */
function hasCleared(arrived: ItemGameState, settings: MatchSettings, rules: MatchRules): boolean {
  if (arrived.status === "completed") return true;
  return settings.goal < rules.requiredIds.size && completedCount(arrived.completedSegmentIds, rules.requiredIds) >= settings.goal;
}

/** Turns whose movement is decided: a pending discard has already moved. */
export function movedTurns(player: PlayerMatch): number {
  return player.moved?.turn ?? 0;
}

/** Turns with nothing left to decide. */
export function finishedTurns(player: PlayerMatch): number {
  return player.game.turn;
}

/** Turns whose die was thrown, even if the adjustment is still open. */
export function rolledTurns(player: PlayerMatch): number {
  return player.game.turn + (player.game.pending ? 1 : 0);
}

function startMatch(room: RoomState, rules: MatchRules): Match {
  // Separate streams: with one seed, equal choices would give two identical games.
  const player = (seat: SeatIndex): PlayerMatch => ({
    game: createItemGame(rules.config, `${room.seed}-${seat}`, rules.network), moved: null, decisions: 0, cleared: false,
  });
  return { round: room.round, seed: room.seed, settings: room.settings, consumed: 0, players: [player(0), player(1)], result: null };
}

function decide(game: ItemGameState, decision: Decision, network: RailwayNetwork): ItemTurnResult {
  switch (decision.k) {
    case "roll": {
      const begun = beginItemTurn(game, { items: decision.item ? [decision.item] : [] }, network);
      // Without a usable adjustment ticket there is nothing to ask, as in the solo game.
      return begun.state.pending?.kind === "roll" && adjustmentOptions(begun.state).length === 0
        ? finishItemTurn(begun.state, null, network) : begun;
    }
    case "adjust":
      return finishItemTurn(game, decision.adjustment, network);
    case "discard":
      return resolveItemDiscard(game, decision.instanceId);
  }
}

function arrivedState(game: ItemGameState): ItemGameState {
  if (game.pending?.kind !== "discard") return game;
  const { position, record } = game.pending;
  return { ...structuredClone(position) as Omit<ItemGameState, "movementHistory" | "pending">,
    movementHistory: [...game.movementHistory, record as ItemTurnRecord], pending: null };
}

function applyDecision(player: PlayerMatch, decision: Decision, settings: MatchSettings, rules: MatchRules): PlayerMatch {
  const counted = { ...player, decisions: player.decisions + 1 };
  let result: ItemTurnResult;
  try {
    result = decide(player.game, decision, rules.network);
  } catch {
    return counted;
  }
  const { state: game, events } = result;
  const pending = game.pending;
  const record = result.record ?? (pending?.kind === "discard" ? pending.record as ItemTurnRecord : null);
  if (!record || decision.k === "discard") return { ...counted, game };
  const after = arrivedState(game);
  return { ...counted, game, cleared: hasCleared(after, settings, rules),
    moved: { turn: record.turn, before: { ...player.game, pending: null }, after, record, events } };
}

function resultOf({ players, settings }: Pick<Match, "players" | "settings">): MatchResult | null {
  const [first, second] = players;
  if (!first.cleared && !second.cleared) return null;
  // The turn someone clears on is still played out by both.
  if (settings.mode === "together" && movedTurns(first) !== movedTurns(second)) return null;
  if (first.cleared && second.cleared) return { ranks: [1, 1], winner: null };
  return first.cleared ? { ranks: [1, 2], winner: 0 } : { ranks: [2, 1], winner: 1 };
}

function applyEntry(match: Match, { seat, d }: LogEntry, rules: MatchRules): Match {
  const consumed = match.consumed + 1;
  const own = match.players[seat];
  if (match.result) return { ...match, consumed };
  const rival = match.players[seat === 0 ? 1 : 0];
  // Both play the same turn: nobody may start the next one early.
  const early = match.settings.mode === "together" && d.k === "roll" && finishedTurns(own) > finishedTurns(rival);
  const next = early || own.cleared ? { ...own, decisions: own.decisions + 1 } : applyDecision(own, d, match.settings, rules);
  const players: Match["players"] = seat === 0 ? [next, match.players[1]] : [match.players[0], next];
  return { ...match, consumed, players, result: resultOf({ players, settings: match.settings }) };
}

/** Continue from `previous` when it is an earlier state of the same game; otherwise replay from the start. */
export function replayMatch(previous: Match | null, room: RoomState, rules: MatchRules): Match | null {
  if (room.status !== "playing") return null;
  const continues = previous !== null && previous.round === room.round && previous.seed === room.seed &&
    previous.consumed <= room.log.length;
  let match = continues ? previous : startMatch(room, rules);
  for (const entry of room.log.slice(match.consumed)) match = applyEntry(match, entry, rules);
  return match;
}

/** Turns both may see: in together mode a movement stays hidden until both have moved. */
export function revealedTurns(match: Match, seat: SeatIndex): number {
  const own = movedTurns(match.players[seat]);
  if (match.settings.mode === "race") return own;
  return Math.min(own, movedTurns(match.players[seat === 0 ? 1 : 0]));
}

/** What a browser may show of one player. */
export interface RevealedPlayer {
  /** Position after the last revealed movement. */
  readonly arrived: ItemGameState;
  readonly moved: MovedTurn | null;
}

export function revealPlayer(match: Match, seat: SeatIndex): RevealedPlayer {
  const { moved, game } = match.players[seat];
  if (!moved) return { arrived: { ...game, pending: null }, moved: null };
  if (moved.turn > revealedTurns(match, seat)) return { arrived: moved.before, moved: null };
  // After a discard the committed game is newer than the arrival.
  return { arrived: game.turn >= moved.turn ? { ...game, pending: null } : moved.after, moved };
}

export type Step =
  | { readonly kind: "roll" }
  | { readonly kind: "adjust" }
  | { readonly kind: "discard" }
  /** This player is done; the other still has to `on`. */
  | { readonly kind: "wait"; readonly on: "roll" | "adjust" | "discard" }
  | { readonly kind: "finished" };

/** What one player has to do now. */
export function nextStep(match: Match, seat: SeatIndex): Step {
  if (match.result) return { kind: "finished" };
  const own = match.players[seat];
  const rival = match.players[seat === 0 ? 1 : 0];
  const { pending } = own.game;
  if (match.settings.mode === "race") return pending ? { kind: pending.kind === "roll" ? "adjust" : "discard" } : { kind: "roll" };
  const turn = Math.min(finishedTurns(own), finishedTurns(rival)) + 1;
  // Dice are shown together, so a die waits for the other's throw before it can be adjusted.
  if (rolledTurns(own) < turn) return { kind: "roll" };
  if (rolledTurns(rival) < turn) return { kind: "wait", on: "roll" };
  if (pending?.kind === "roll") return { kind: "adjust" };
  if (movedTurns(rival) < turn) return { kind: "wait", on: "adjust" };
  if (pending?.kind === "discard") return { kind: "discard" };
  if (finishedTurns(rival) < turn) return { kind: "wait", on: "discard" };
  return { kind: "roll" };
}
