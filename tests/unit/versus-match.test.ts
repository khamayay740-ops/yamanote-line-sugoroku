import { describe, expect, it } from "vitest";
import { ITEM_GAME_CONFIG } from "../../src/features/game/gameConfig";
import { completedCount, createMatchRules, type Match, movedTurns, nextStep, replayMatch, revealPlayer } from "../../src/features/versus/match";
import type { Decision, LogEntry, MatchSettings, RoomState, SeatIndex } from "../../src/features/versus/protocol";
import { loadRealNetwork } from "./helpers/versusNetwork";

const rules = createMatchRules(ITEM_GAME_CONFIG, await loadRealNetwork());
const seat = { name: "p", ready: false, vacant: false };

function room(settings: MatchSettings, seed: string, log: readonly LogEntry[] = []): RoomState {
  return { status: "playing", rules: "r", settings, seats: [seat, seat], round: 1, seed, log };
}

function choose(match: Match, player: SeatIndex): Decision {
  const { pending } = match.players[player].game;
  if (pending?.kind === "discard") return { k: "discard", instanceId: pending.item.id };
  if (pending?.kind === "roll") return { k: "adjust", adjustment: null };
  return { k: "roll", item: null };
}

/** Plays with whichever allowed player `prefer` names first. */
function playOut(settings: MatchSettings, seed: string, prefer: (step: number) => SeatIndex, limit = 4000): { match: Match; log: LogEntry[] } {
  const log: LogEntry[] = [];
  let match = replayMatch(null, room(settings, seed), rules)!;
  for (let step = 0; !match.result; step += 1) {
    if (step > limit) throw new Error("The match did not end");
    const first = prefer(step);
    const player = ([first, first === 0 ? 1 : 0] as const).find((index) => !["wait", "finished"].includes(nextStep(match, index).kind));
    if (player === undefined) throw new Error("Deadlock: nobody may act");
    log.push({ seat: player, d: choose(match, player) });
    match = replayMatch(match, room(settings, seed, log), rules)!;
  }
  return { match, log };
}

describe("two-player match", () => {
  it.each([10, 20, 30] as const)("plays a together match to %i segments, both on the same last turn", (goal) => {
    const { match, log } = playOut({ mode: "together", goal }, `together-${goal}`, (step) => (step % 3 === 0 ? 1 : 0));
    expect(movedTurns(match.players[0])).toBe(movedTurns(match.players[1]));
    const winner = match.result!.winner;
    const counts = match.players.map((player) => completedCount(player.moved!.after.completedSegmentIds, rules.requiredIds));
    if (winner !== null) {
      expect(counts[winner]).toBeGreaterThanOrEqual(goal);
      expect(match.players[winner].cleared).toBe(true);
      expect(match.players[winner === 0 ? 1 : 0].cleared).toBe(false);
    }
    if (goal === 30) expect(match.players[winner ?? 0].game.currentStationId).toBe(ITEM_GAME_CONFIG.startStationId);
    // A device that reloads sees exactly the match the other one followed live.
    expect(replayMatch(null, room({ mode: "together", goal }, `together-${goal}`, log), rules)).toEqual(match);
  });

  it("ends a race at the first clear without waiting for the other", () => {
    const { match } = playOut({ mode: "race", goal: 10 }, "race", (step) => (step % 4 === 0 ? 1 : 0));
    expect(match.result!.winner).not.toBeNull();
    expect(movedTurns(match.players[0])).not.toBe(movedTurns(match.players[1]));
    expect(nextStep(match, 0)).toEqual({ kind: "finished" });
  });

  it("gives the two players different dice from one seed", () => {
    const { match } = playOut({ mode: "together", goal: 10 }, "streams", () => 0);
    const rolls = match.players.map((player) => player.game.movementHistory.map((record) => ("rawRoll" in record ? record.rawRoll : 0)).join(""));
    expect(rolls[0]).not.toBe(rolls[1]);
  });

  it("hides a movement in together mode until both have rolled", () => {
    const settings: MatchSettings = { mode: "together", goal: 30 };
    const one = replayMatch(null, room(settings, "hidden", [{ seat: 0, d: { k: "roll", item: null } }]), rules)!;
    expect(movedTurns(one.players[0])).toBe(1);
    expect(nextStep(one, 0)).toEqual({ kind: "wait", on: "roll" });
    expect(revealPlayer(one, 0).moved).toBeNull();
    expect(revealPlayer(one, 0).arrived.currentStationId).toBe(ITEM_GAME_CONFIG.startStationId);
    const both = replayMatch(one, room(settings, "hidden", [{ seat: 0, d: { k: "roll", item: null } }, { seat: 1, d: { k: "roll", item: null } }]), rules)!;
    expect(revealPlayer(both, 0).moved?.turn).toBe(1);
    expect(revealPlayer(both, 1).moved?.turn).toBe(1);
  });

  it("ignores an early or illegal decision without losing its place", () => {
    const settings: MatchSettings = { mode: "together", goal: 30 };
    const log: LogEntry[] = [
      { seat: 0, d: { k: "roll", item: { kind: "double", instanceId: "item-9" } } },
      { seat: 0, d: { k: "roll", item: null } },
      { seat: 0, d: { k: "roll", item: null } },
    ];
    const match = replayMatch(null, room(settings, "illegal", log), rules)!;
    expect(movedTurns(match.players[0])).toBe(1);
    expect(match.players[0].decisions).toBe(3);
  });

  it("starts over when the room moved on to a rematch", () => {
    const settings: MatchSettings = { mode: "race", goal: 10 };
    const before = replayMatch(null, room(settings, "one", [{ seat: 0, d: { k: "roll", item: null } }]), rules);
    const after = replayMatch(before, { ...room(settings, "two"), round: 2 }, rules)!;
    expect(movedTurns(after.players[0])).toBe(0);
  });
});
